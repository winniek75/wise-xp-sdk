/**
 * WISE English Portal - Shared XP SDK
 * Drop this into any game to connect to the shared XP system.
 *
 * Usage:
 *   <script src="https://wise-xp-sdk.vercel.app/wise-xp.js"></script>
 *
 *   // Initialize (call once on page load)
 *   await WiseXP.init('eiken-game');
 *
 *   // Report game result
 *   await WiseXP.reportGame({ score: 1500, correct: 8, total: 10, maxCombo: 5, grade: '5' });
 *
 *   // Report wrong answer
 *   await WiseXP.reportWrong({ question: '"apple" means?', correct: 'apple', playerAnswer: 'orange' });
 *   WiseXP.reportAnswer({ item: 'w:5:apple', correct: true });   // 1問ごとの記録
 *
 *   // Get player stats
 *   const stats = await WiseXP.getStats();
 */

(function (root) {
  'use strict';

  const SUPABASE_URL = 'https://nrkhfkxzfaycehaxfdek.supabase.co';
  const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5ya2hma3h6ZmF5Y2VoYXhmZGVrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkyNjY0MTEsImV4cCI6MjA5NDg0MjQxMX0.-GC_51aIDQGleMaWqa4Q7Y6qSynZiVZcSWnSYOMHfZw';
  const STORAGE_KEY = 'wise_xp_player_id';
  const XP_PER_LEVEL = 500;

  let handoffId = null;
  // 学習ホームで名前をえらんだ生徒が来たとき（?wsp=記録先のID）は、その生徒の記録として続ける。
  // ゲームが始まる前に入れかえ、住所欄からは消しておく。
  try {
    const u = new URL(window.location.href);
    const wsp = u.searchParams.get('wsp');
    if (wsp !== null) {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wsp)) handoffId = wsp.toLowerCase();
      u.searchParams.delete('wsp');
      window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
      // 保存できない端末でも、このページのあいだは handoffId で本人の記録として続ける
      if (handoffId) localStorage.setItem(STORAGE_KEY, handoffId);
    }
  } catch (e) { /* 使えない環境では何もしない */ }

  let playerId = null;
  let gameSlug = null;
  let initialized = false;
  const inIframe = window.parent !== window;

  // ---- MoWISE postMessage bridge ----
  // When running inside MoWISE iframe, forward scores to parent
  const notifyParent = (type, payload) => {
    if (inIframe) {
      window.parent.postMessage({
        type: type,
        payload: payload,
        source: 'mowise-game'
      }, '*');
    }
  };

  // Listen for INIT_GAME from MoWISE parent
  if (inIframe) {
    window.addEventListener('message', (e) => {
      if (e.data && e.data.source === 'mowise-parent' && e.data.type === 'INIT_GAME') {
        // Parent wants to override gameId
        if (e.data.payload && e.data.payload.gameId) {
          gameSlug = e.data.payload.gameId;
        }
      }
    });
  }

  // ---- オンラインレッスン部屋 ----
  // レッスン部屋（wise-englishclub.com/lesson/）の中に開かれたときだけ、画面共有の部品 wise-live.js を読み込む。
  // ふつうに開いたときは読み込まない。wise-live.js は部屋のページから合図が来るまで何も送らない。
  if (inIframe && !root.__wiseLive) {
    try {
      const cs = document.currentScript && document.currentScript.src;
      const liveSrc = cs && /wise-xp\.js(\?.*)?$/.test(cs)
        ? cs.replace(/wise-xp\.js(\?.*)?$/, 'wise-live.js')
        : 'https://cdn.jsdelivr.net/gh/winniek75/wise-xp-sdk@main/wise-live.js';
      const s = document.createElement('script');
      s.src = liveSrc; s.async = true;
      (document.head || document.documentElement).appendChild(s);
    } catch (e) { /* 読み込めなくてもゲームはそのまま動く */ }
  }

  // ---- 実際に解いていた時間（アクティブ時間） ----
  // 画面が見えていて、最後のタップ・クリック・キー入力から20秒以内の時間だけを1秒ずつ数える。
  // 開いたまま放っておいた時間や、別のタブを見ている時間は数えない。
  const IDLE_LIMIT_MS = 20000;
  let lastInput = 0;
  let activeSec = 0;
  const markInput = () => { lastInput = Date.now(); };
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) =>
    window.addEventListener(ev, markInput, { capture: true, passive: true }));
  setInterval(() => {
    if (document.visibilityState === 'visible' && Date.now() - lastInput < IDLE_LIMIT_MS) activeSec++;
  }, 1000);
  const takeActiveSeconds = () => { const s = activeSec; activeSec = 0; return s; };

  // ---- Supabase REST helpers ----
  const headers = () => ({
    'Content-Type': 'application/json',
    'apikey': SUPABASE_KEY,
    'Authorization': `Bearer ${SUPABASE_KEY}`,
    'Prefer': 'return=representation'
  });

  const api = async (table, method, body, query = '') => {
    const url = `${SUPABASE_URL}/rest/v1/${table}${query}`;
    const opts = { method, headers: headers() };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    if (!res.ok) {
      const text = await res.text();
      console.error(`[WiseXP] API error: ${method} ${table}${query}`, text);
      return null;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };

  // ---- 1問ごとの記録（どの項目・どの単語を、正解したか） ----
  // reportAnswer で受け取った記録をためておき、まとめて answer_events に送る。
  // 20件たまったとき・5秒ごと・reportGame のとき・ページを閉じるときに送る。
  const answerQueue = [];
  const flushAnswers = (keepalive = false) => {
    if (!playerId || !gameSlug || answerQueue.length === 0) return Promise.resolve();
    const rows = answerQueue.splice(0, answerQueue.length).map((a) => ({ player_id: playerId, game_slug: gameSlug, ...a }));
    return fetch(`${SUPABASE_URL}/rest/v1/answer_events`, {
      method: 'POST',
      headers: { ...headers(), 'Prefer': 'return=minimal' },
      body: JSON.stringify(rows),
      keepalive
    }).then((res) => {
      if (!res.ok) res.text().then((t) => console.error('[WiseXP] answer_events error', t));
    }).catch((e) => console.error('[WiseXP] answer_events error', e));
  };
  setInterval(() => { flushAnswers(); }, 5000);
  window.addEventListener('pagehide', () => { flushAnswers(true); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAnswers(true); });

  // ---- Player management ----
  // URLパラメータからプレイヤー名を取得
  const getPlayerParam = () => {
    try {
      const p = new URLSearchParams(window.location.search).get('player');
      return p ? p.trim() : null;
    } catch { return null; }
  };

  const getOrCreatePlayer = async () => {
    const paramName = getPlayerParam();

    // ?player= がある場合: その名前のプレイヤーを検索/作成
    if (paramName) {
      // まず同名プレイヤーを検索
      const existing = await api('players', 'GET', null, `?display_name=eq.${encodeURIComponent(paramName)}&select=*&limit=1`);
      if (existing && existing.length > 0) {
        playerId = existing[0].id;
        localStorage.setItem(STORAGE_KEY, playerId);
        return existing[0];
      }
      // なければその名前で新規作成
      const emojis = ['🐥', '🐱', '🐶', '🐼', '🐰', '🐻', '🐧', '🦊'];
      const result = await api('players', 'POST', {
        display_name: paramName,
        avatar_emoji: emojis[Math.floor(Math.random() * emojis.length)]
      });
      if (result && result.length > 0) {
        playerId = result[0].id;
        localStorage.setItem(STORAGE_KEY, playerId);
        return result[0];
      }
    }

    // 従来のフロー: localStorageのIDから復元
    let stored = handoffId;
    if (!stored) { try { stored = localStorage.getItem(STORAGE_KEY); } catch (e) { stored = null; } }
    if (stored) {
      const rows = await api('players', 'GET', null, `?id=eq.${stored}&select=*`);
      if (rows && rows.length > 0) {
        playerId = stored;
        // ?player= で名前が変わっていたら更新
        if (paramName && rows[0].display_name !== paramName) {
          await api('players', 'PATCH', { display_name: paramName }, `?id=eq.${stored}`);
          rows[0].display_name = paramName;
        }
        return rows[0];
      }
    }

    // 新規作成（ランダム名）
    const names = ['ひよこ', 'こねこ', 'こいぬ', 'パンダ', 'うさぎ', 'くま', 'ペンギン', 'きつね'];
    const emojis = ['🐥', '🐱', '🐶', '🐼', '🐰', '🐻', '🐧', '🦊'];
    const idx = Math.floor(Math.random() * names.length);
    const num = Math.floor(Math.random() * 1000);

    const result = await api('players', 'POST', {
      display_name: `${names[idx]}${num}`,
      avatar_emoji: emojis[idx]
    });

    if (result && result.length > 0) {
      playerId = result[0].id;
      localStorage.setItem(STORAGE_KEY, playerId);
      return result[0];
    }
    return null;
  };

  // ---- Streak management ----
  const updateStreak = async (player) => {
    const today = new Date().toISOString().slice(0, 10);
    if (player.streak_last_date === today) return player;

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().slice(0, 10);

    const newCurrent = player.streak_last_date === yesterdayStr ? player.streak_current + 1 : 1;
    const newBest = Math.max(player.streak_best, newCurrent);

    await api('players', 'PATCH', {
      streak_current: newCurrent,
      streak_best: newBest,
      streak_last_date: today,
      updated_at: new Date().toISOString()
    }, `?id=eq.${playerId}`);

    return { ...player, streak_current: newCurrent, streak_best: newBest, streak_last_date: today };
  };

  // ---- Achievement checking ----
  const checkAchievements = async (player) => {
    const earned = await api('player_achievements', 'GET', null, `?player_id=eq.${playerId}&select=achievement_id`);
    const earnedIds = new Set((earned || []).map(e => e.achievement_id));
    const toEarn = [];

    if (player.games_played >= 1 && !earnedIds.has('first_game')) toEarn.push('first_game');
    if (player.games_played >= 10 && !earnedIds.has('games_10')) toEarn.push('games_10');
    if (player.games_played >= 50 && !earnedIds.has('games_50')) toEarn.push('games_50');
    if (player.games_played >= 100 && !earnedIds.has('games_100')) toEarn.push('games_100');
    if (player.streak_current >= 3 && !earnedIds.has('streak_3')) toEarn.push('streak_3');
    if (player.streak_current >= 7 && !earnedIds.has('streak_7')) toEarn.push('streak_7');
    if (player.streak_current >= 30 && !earnedIds.has('streak_30')) toEarn.push('streak_30');
    if (player.level >= 5 && !earnedIds.has('level_5')) toEarn.push('level_5');
    if (player.level >= 10 && !earnedIds.has('level_10')) toEarn.push('level_10');
    if (player.level >= 25 && !earnedIds.has('level_25')) toEarn.push('level_25');

    let bonusXP = 0;
    for (const id of toEarn) {
      await api('player_achievements', 'POST', { player_id: playerId, achievement_id: id });
      // Get achievement XP reward
      const ach = await api('achievements', 'GET', null, `?id=eq.${id}&select=xp_reward`);
      if (ach && ach[0]) bonusXP += ach[0].xp_reward;
    }

    if (bonusXP > 0) {
      const newXP = player.total_xp + bonusXP;
      const newLevel = Math.floor(newXP / XP_PER_LEVEL) + 1;
      await api('players', 'PATCH', { total_xp: newXP, level: newLevel }, `?id=eq.${playerId}`);
    }

    return toEarn;
  };

  // ---- Mobile optimization CSS injection ----
  const injectMobileCSS = () => {
    if (document.getElementById('wise-xp-mobile-css')) return;
    const style = document.createElement('style');
    style.id = 'wise-xp-mobile-css';
    style.textContent = `
      @media (max-width: 768px) {
        button, [role="button"], a.btn, .btn, input[type="submit"] {
          min-height: 44px !important;
          min-width: 44px !important;
        }
        input, select, textarea {
          font-size: 16px !important;
        }
      }
      @media (hover: none) and (pointer: coarse) {
        button:active, [role="button"]:active {
          transform: scale(0.97) !important;
          transition: transform 0.1s !important;
        }
      }
      html {
        -webkit-text-size-adjust: 100%;
        touch-action: manipulation;
      }
    `;
    document.head.appendChild(style);
  };

  // ---- XP Status Widget ----
  let renderWidget = (player) => {
    injectMobileCSS();
    const isMobile = window.innerWidth <= 768;
    let widget = document.getElementById('wise-xp-widget');
    if (!widget) {
      widget = document.createElement('div');
      widget.id = 'wise-xp-widget';
      widget.style.cssText = `
        position:fixed;top:${isMobile ? '4px' : '8px'};right:${isMobile ? '4px' : '8px'};z-index:9999;
        background:rgba(15,15,26,0.95);border-radius:${isMobile ? '12px' : '16px'};
        padding:${isMobile ? '6px 10px' : '8px 14px'};
        display:flex;align-items:center;gap:${isMobile ? '6px' : '8px'};
        border:2px solid rgba(255,217,61,0.3);
        box-shadow:0 4px 20px rgba(0,0,0,0.4);
        font-family:'M PLUS Rounded 1c',sans-serif;font-size:${isMobile ? '11px' : '13px'};
        cursor:pointer;transition:all 0.3s;
        -webkit-tap-highlight-color:transparent;
      `;
      widget.addEventListener('mouseenter', () => { widget.style.transform = 'scale(1.05)'; });
      widget.addEventListener('mouseleave', () => { widget.style.transform = 'scale(1)'; });
      document.body.appendChild(widget);
    }

    const pct = ((player.total_xp % XP_PER_LEVEL) / XP_PER_LEVEL * 100).toFixed(0);
    widget.innerHTML = `
      <span style="font-size:18px">${player.avatar_emoji}</span>
      <div style="display:flex;flex-direction:column;gap:2px">
        <div style="display:flex;align-items:center;gap:6px">
          <span style="background:linear-gradient(135deg,#ffd93d,#ff8e53);color:#1a1a2e;
            border-radius:50%;width:22px;height:22px;display:flex;align-items:center;justify-content:center;
            font-weight:900;font-size:11px">${player.level}</span>
          <span style="color:#ffd93d;font-weight:700;font-size:12px">${player.total_xp.toLocaleString()} XP</span>
          <span style="color:#00d9ff;font-size:11px">🪙${(player.coins||0).toLocaleString()}</span>
          ${player.streak_current > 0 ? `<span style="color:#ff6b9d;font-size:11px">🔥${player.streak_current}</span>` : ''}
        </div>
        <div style="height:3px;background:#333;border-radius:2px;width:80px;overflow:hidden">
          <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#ffd93d,#ff8e53);border-radius:2px;transition:width 0.5s"></div>
        </div>
      </div>
    `;
  };

  // ---- Reward Popup ----
  const showRewardPopup = (coins, type, xp) => {
    const existing = document.getElementById('wise-xp-reward');
    if (existing) existing.remove();

    const colors = { normal:'#00d9ff', bonus:'#ffd93d', rare:'#c44eff', legendary:'#ff6b9d' };
    const labels = { normal:'REWARD!', bonus:'BONUS! x2', rare:'RARE! x3', legendary:'LEGENDARY! x5' };
    const emojis = { normal:'🪙', bonus:'💰', rare:'💎', legendary:'👑' };
    const bgGradients = {
      normal:'linear-gradient(135deg,#0f2027,#203a43)',
      bonus:'linear-gradient(135deg,#f7971e,#ffd200)',
      rare:'linear-gradient(135deg,#8e2de2,#4a00e0)',
      legendary:'linear-gradient(135deg,#ff416c,#ff4b2b)'
    };

    const popup = document.createElement('div');
    popup.id = 'wise-xp-reward';
    popup.style.cssText = `
      position:fixed;inset:0;z-index:10001;display:flex;align-items:center;justify-content:center;
      background:rgba(0,0,0,0.6);backdrop-filter:blur(4px);
      animation:wise-fade-in 0.3s ease;
    `;
    popup.innerHTML = `
      <div style="background:${bgGradients[type]};border-radius:24px;padding:32px;text-align:center;
        min-width:280px;border:3px solid ${colors[type]};
        box-shadow:0 0 60px ${colors[type]}40;
        animation:wise-pop 0.5s cubic-bezier(0.34,1.56,0.64,1);font-family:'M PLUS Rounded 1c',sans-serif">
        <div style="font-size:48px;margin-bottom:8px;animation:wise-bounce 0.6s ease infinite">${emojis[type]}</div>
        <div style="font-size:24px;font-weight:900;color:${type==='bonus'?'#1a1a2e':'white'};
          text-shadow:0 2px 10px rgba(0,0,0,0.3)">${labels[type]}</div>
        <div style="font-size:36px;font-weight:900;color:${type==='bonus'?'#1a1a2e':'white'};
          margin:12px 0">${emojis[type]} +${coins}</div>
        <div style="font-size:14px;color:${type==='bonus'?'#333':'rgba(255,255,255,0.7)'}">+${xp} XP</div>
        <div style="margin-top:16px;font-size:12px;color:${type==='bonus'?'#555':'rgba(255,255,255,0.5)'}">タップして閉じる</div>
      </div>
    `;
    popup.onclick = () => popup.remove();
    document.body.appendChild(popup);
    setTimeout(() => { if (popup.parentNode) popup.remove(); }, 4000);
  };

  // Inject reward animations
  const injectRewardCSS = () => {
    if (document.getElementById('wise-xp-reward-css')) return;
    const style = document.createElement('style');
    style.id = 'wise-xp-reward-css';
    style.textContent = `
      @keyframes wise-fade-in{from{opacity:0}to{opacity:1}}
      @keyframes wise-pop{0%{transform:scale(0) rotate(-5deg)}60%{transform:scale(1.1) rotate(2deg)}100%{transform:scale(1) rotate(0deg)}}
      @keyframes wise-bounce{0%,100%{transform:translateY(0)}50%{transform:translateY(-8px)}}
    `;
    document.head.appendChild(style);
  };

  // ---- Public API ----
  const WiseXP = {
    /**
     * Initialize the SDK. Call once per page.
     * @param {string} slug - Game identifier (e.g. 'eiken-game')
     */
    init: async function (slug) {
      if (initialized && gameSlug === slug) return;
      gameSlug = slug;
      injectRewardCSS();
      const player = await getOrCreatePlayer();
      if (player) {
        const updated = await updateStreak(player);
        renderWidget(updated);
        initialized = true;
      }
      // Notify MoWISE parent that game is ready
      notifyParent('GAME_READY', { gameId: slug, version: '2.0' });
    },

    /**
     * Report a completed game session.
     * @returns {{ xpEarned, newLevel, achievements, player }}
     */
    reportGame: async function ({ score = 0, correct = 0, total = 0, maxCombo = 0, grade = '', durationSeconds = 0 } = {}) {
      if (!playerId || !gameSlug) { console.warn('[WiseXP] Not initialized'); return null; }

      const xpEarned = score;
      // 前回の記録から今までの「実際に解いていた時間」。測れなかったとき（0秒）だけ、ゲームが渡した値を使う（1問20秒まで）。
      const active = takeActiveSeconds();
      const duration = active > 0 ? active : Math.min(Number(durationSeconds) || 0, (Number(total) || 0) * 20);

      await flushAnswers();

      // Insert game session
      await api('game_sessions', 'POST', {
        player_id: playerId,
        game_slug: gameSlug,
        grade: String(grade),
        score,
        xp_earned: xpEarned,
        correct_count: correct,
        total_questions: total,
        max_combo: maxCombo,
        duration_seconds: duration
      });

      // Update player stats
      const rows = await api('players', 'GET', null, `?id=eq.${playerId}&select=*`);
      if (!rows || !rows[0]) return null;
      const player = rows[0];

      const newXP = player.total_xp + xpEarned;
      const newLevel = Math.floor(newXP / XP_PER_LEVEL) + 1;
      const newGames = player.games_played + 1;

      await api('players', 'PATCH', {
        total_xp: newXP,
        level: newLevel,
        games_played: newGames,
        updated_at: new Date().toISOString()
      }, `?id=eq.${playerId}`);

      const updatedPlayer = { ...player, total_xp: newXP, level: newLevel, games_played: newGames };

      // Award coins (2 per correct answer + bonus)
      const baseCoins = correct * 2;
      const bonusRoll = Math.random();
      let coinMultiplier = 1;
      let rewardType = 'normal';
      if (bonusRoll < 0.02) { coinMultiplier = 5; rewardType = 'legendary'; }
      else if (bonusRoll < 0.07) { coinMultiplier = 3; rewardType = 'rare'; }
      else if (bonusRoll < 0.20) { coinMultiplier = 2; rewardType = 'bonus'; }
      const coinsEarned = baseCoins * coinMultiplier;

      if (coinsEarned > 0) {
        const newCoins = (updatedPlayer.coins || 0) + coinsEarned;
        await api('players', 'PATCH', { coins: newCoins, total_coins_earned: (updatedPlayer.total_coins_earned || 0) + coinsEarned }, `?id=eq.${playerId}`);
        await api('coin_transactions', 'POST', { player_id: playerId, amount: coinsEarned, reason: 'game_reward', details: { game: gameSlug, multiplier: coinMultiplier, type: rewardType } });
        updatedPlayer.coins = newCoins;
      }

      // Show reward popup
      showRewardPopup(coinsEarned, rewardType, xpEarned);

      // Check achievements
      const newAchievements = await checkAchievements(updatedPlayer);

      // Check perfect game achievement
      if (correct === total && total > 0) {
        const earned = await api('player_achievements', 'GET', null, `?player_id=eq.${playerId}&achievement_id=eq.perfect_game`);
        if (!earned || earned.length === 0) {
          await api('player_achievements', 'POST', { player_id: playerId, achievement_id: 'perfect_game' });
          newAchievements.push('perfect_game');
        }
      }

      // Check combo achievement
      if (maxCombo >= 10) {
        const earned = await api('player_achievements', 'GET', null, `?player_id=eq.${playerId}&achievement_id=eq.combo_10`);
        if (!earned || earned.length === 0) {
          await api('player_achievements', 'POST', { player_id: playerId, achievement_id: 'combo_10' });
          newAchievements.push('combo_10');
        }
      }

      // Update widget
      renderWidget(updatedPlayer);

      // Forward to MoWISE parent via postMessage
      notifyParent('GAME_COMPLETE', {
        gameId: gameSlug,
        score: score,
        accuracy: total > 0 ? Math.round((correct / total) * 100) : null,
        timeSpent: durationSeconds || null,
        xpEarned: xpEarned,
        coinsEarned: coinsEarned,
        completed: true,
        metadata: { correct, total, maxCombo, grade }
      });

      return { xpEarned, newLevel, achievements: newAchievements, player: updatedPlayer };
    },

    /**
     * 1問ごとの答えを記録する（保護者・先生の画面の「覚えた単語・項目」に使う）。
     * item は項目のキー。例：単語 'w:5:apple'、フォニックスの音 'ph:sh'、つづり 'sp:ai'、文法 'gr:g5-be'。
     * @param {{ item: string, correct: boolean }} answer
     */
    reportAnswer: function ({ item, correct } = {}) {
      if (!item) return;
      answerQueue.push({ item: String(item).slice(0, 120), correct: !!correct });
      if (answerQueue.length >= 20) flushAnswers();
    },

    /**
     * Report a wrong answer for cross-game review.
     */
    reportWrong: async function ({ question, correct: correctAnswer, playerAnswer } = {}) {
      if (!playerId || !gameSlug) return;

      // Upsert: increment wrong_count if exists
      const existing = await api('wrong_answers', 'GET', null,
        `?player_id=eq.${playerId}&game_slug=eq.${gameSlug}&question_text=eq.${encodeURIComponent(question)}&select=id,wrong_count`);

      if (existing && existing.length > 0) {
        await api('wrong_answers', 'PATCH', {
          wrong_count: existing[0].wrong_count + 1,
          player_answer: playerAnswer,
          last_wrong_at: new Date().toISOString(),
          mastered: false
        }, `?id=eq.${existing[0].id}`);
      } else {
        await api('wrong_answers', 'POST', {
          player_id: playerId,
          game_slug: gameSlug,
          question_text: question,
          correct_answer: correctAnswer,
          player_answer: playerAnswer
        });
      }
    },

    /**
     * Mark a previously wrong answer as mastered.
     */
    markMastered: async function (question) {
      if (!playerId || !gameSlug) return;
      await api('wrong_answers', 'PATCH', { mastered: true },
        `?player_id=eq.${playerId}&game_slug=eq.${gameSlug}&question_text=eq.${encodeURIComponent(question)}`);
    },

    /**
     * Get current player stats.
     */
    getStats: async function () {
      if (!playerId) return null;
      const rows = await api('players', 'GET', null, `?id=eq.${playerId}&select=*`);
      return rows && rows[0] ? rows[0] : null;
    },

    /**
     * Get player's game history.
     */
    getHistory: async function (limit = 20) {
      if (!playerId) return [];
      const rows = await api('game_sessions', 'GET', null,
        `?player_id=eq.${playerId}&order=played_at.desc&limit=${limit}&select=*`);
      return rows || [];
    },

    /**
     * Get player's wrong answers for review.
     */
    getWrongAnswers: async function (gameOnly = false) {
      if (!playerId) return [];
      let query = `?player_id=eq.${playerId}&mastered=eq.false&order=wrong_count.desc&select=*`;
      if (gameOnly && gameSlug) query += `&game_slug=eq.${gameSlug}`;
      const rows = await api('wrong_answers', 'GET', null, query);
      return rows || [];
    },

    /**
     * Get player's achievements.
     */
    getAchievements: async function () {
      if (!playerId) return { earned: [], all: [] };
      const [earned, all] = await Promise.all([
        api('player_achievements', 'GET', null, `?player_id=eq.${playerId}&select=achievement_id,earned_at`),
        api('achievements', 'GET', null, '?select=*')
      ]);
      return { earned: earned || [], all: all || [] };
    },

    /**
     * Get leaderboard for a specific game.
     */
    getLeaderboard: async function (gameSlugOverride, limit = 10) {
      const slug = gameSlugOverride || gameSlug;
      const rows = await api('game_sessions', 'GET', null,
        `?game_slug=eq.${slug}&order=score.desc&limit=${limit}&select=score,player_id,played_at,correct_count,total_questions`);
      if (!rows) return [];

      // Fetch player names
      const playerIds = [...new Set(rows.map(r => r.player_id))];
      const players = await api('players', 'GET', null,
        `?id=in.(${playerIds.join(',')})&select=id,display_name,avatar_emoji,level`);
      const playerMap = {};
      (players || []).forEach(p => { playerMap[p.id] = p; });

      return rows.map(r => ({
        ...r,
        player: playerMap[r.player_id] || { display_name: '???', avatar_emoji: '?', level: 1 }
      }));
    },

    /**
     * Generate a 6-digit parent access code.
     * @returns {string} The access code
     */
    generateParentCode: async function () {
      if (!playerId) return null;
      const res = await api('rpc/generate_parent_code', 'POST', { p_player_id: playerId });
      return res;
    },

    /**
     * Get existing parent access code.
     */
    getParentCode: async function () {
      if (!playerId) return null;
      const rows = await api('parent_access', 'GET', null, `?player_id=eq.${playerId}&select=access_code`);
      return rows && rows[0] ? rows[0].access_code : null;
    },

    /**
     * Update player profile.
     */
    updateProfile: async function ({ displayName, avatarEmoji } = {}) {
      if (!playerId) return null;
      const patch = {};
      if (displayName) patch.display_name = displayName;
      if (avatarEmoji) patch.avatar_emoji = avatarEmoji;
      patch.updated_at = new Date().toISOString();
      const res = await api('players', 'PATCH', patch, `?id=eq.${playerId}`);
      if (res && res[0]) renderWidget(res[0]);
      return res ? res[0] : null;
    },

    /**
     * Show the profile/settings modal. Call this from a settings button.
     */
    showProfile: async function () {
      const player = await WiseXP.getStats();
      if (!player) return;

      let parentCode = await WiseXP.getParentCode();
      const portalUrl = 'https://wise-english-portal-winniek75s-projects.vercel.app/parent';

      // Remove existing modal
      const existing = document.getElementById('wise-xp-modal');
      if (existing) existing.remove();

      const modal = document.createElement('div');
      modal.id = 'wise-xp-modal';
      modal.style.cssText = `
        position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;
        background:rgba(0,0,0,0.7);backdrop-filter:blur(4px);
      `;

      const avatarOptions = ['🐱','🐶','🐼','🐰','🐻','🐧','🦊','🐥','🦁','🐸','🦄','🐨'];

      const renderModal = () => {
        modal.innerHTML = `
          <div style="background:#1a1a2e;border-radius:24px;padding:32px;max-width:380px;width:90%;
            border:2px solid rgba(255,255,255,0.1);box-shadow:0 20px 60px rgba(0,0,0,0.5);
            font-family:'M PLUS Rounded 1c',sans-serif;color:white;position:relative">
            <button id="wise-xp-close" style="position:absolute;top:12px;right:16px;background:none;
              border:none;color:#999;font-size:24px;cursor:pointer">&times;</button>
            <div style="text-align:center;margin-bottom:20px">
              <div style="font-size:48px;margin-bottom:8px">${player.avatar_emoji}</div>
              <div style="font-size:20px;font-weight:900">${player.display_name}</div>
              <div style="color:#ffd93d;font-size:14px;margin-top:4px">Lv.${player.level} / ${player.total_xp.toLocaleString()} XP</div>
            </div>
            <div style="margin-bottom:16px">
              <div style="font-size:12px;color:#999;margin-bottom:8px">アバターを変更</div>
              <div style="display:flex;flex-wrap:wrap;gap:8px;justify-content:center">
                ${avatarOptions.map(e => `
                  <button class="wise-avatar-btn" data-emoji="${e}" style="font-size:24px;width:40px;height:40px;
                    border-radius:10px;border:2px solid ${e === player.avatar_emoji ? '#ffd93d' : 'transparent'};
                    background:${e === player.avatar_emoji ? 'rgba(255,217,61,0.2)' : 'rgba(255,255,255,0.05)'};
                    cursor:pointer;display:flex;align-items:center;justify-content:center">${e}</button>
                `).join('')}
              </div>
            </div>
            <div style="background:rgba(139,92,246,0.15);border:2px solid rgba(139,92,246,0.3);
              border-radius:16px;padding:16px;text-align:center;margin-bottom:16px">
              <div style="font-size:12px;color:#a78bfa;margin-bottom:8px">保護者アクセスコード</div>
              ${parentCode ? `
                <div style="font-size:32px;font-weight:900;letter-spacing:8px;color:white;
                  font-family:monospace;margin-bottom:8px">${parentCode}</div>
                <div style="font-size:11px;color:#999">保護者はこのコードでダッシュボードにアクセスできます</div>
              ` : `
                <button id="wise-gen-code" style="background:linear-gradient(135deg,#8b5cf6,#ec4899);
                  color:white;border:none;border-radius:12px;padding:10px 24px;font-weight:700;
                  font-size:14px;cursor:pointer">コードを発行する</button>
              `}
            </div>
            ${parentCode ? `
              <a href="${portalUrl}" target="_blank" style="display:block;text-align:center;
                color:#a78bfa;font-size:12px;text-decoration:underline;margin-bottom:8px">
                保護者ダッシュボードを開く
              </a>
            ` : ''}
            <div style="display:flex;gap:8px;margin-top:16px">
              <div style="flex:1;background:rgba(255,255,255,0.05);border-radius:12px;padding:12px;text-align:center">
                <div style="font-size:20px;font-weight:900">${player.games_played}</div>
                <div style="font-size:10px;color:#999">プレイ回数</div>
              </div>
              <div style="flex:1;background:rgba(255,255,255,0.05);border-radius:12px;padding:12px;text-align:center">
                <div style="font-size:20px;font-weight:900;color:#ff6b9d">${player.streak_current > 0 ? player.streak_current + '日' : '-'}</div>
                <div style="font-size:10px;color:#999">連続</div>
              </div>
              <div style="flex:1;background:rgba(255,255,255,0.05);border-radius:12px;padding:12px;text-align:center">
                <div style="font-size:20px;font-weight:900;color:#ffd93d">${player.streak_best}</div>
                <div style="font-size:10px;color:#999">最長記録</div>
              </div>
            </div>
          </div>
        `;

        // Event listeners
        modal.querySelector('#wise-xp-close').onclick = () => modal.remove();
        modal.onclick = (e) => { if (e.target === modal) modal.remove(); };

        const genBtn = modal.querySelector('#wise-gen-code');
        if (genBtn) {
          genBtn.onclick = async () => {
            genBtn.textContent = '発行中...';
            genBtn.disabled = true;
            parentCode = await WiseXP.generateParentCode();
            renderModal();
          };
        }

        modal.querySelectorAll('.wise-avatar-btn').forEach(btn => {
          btn.onclick = async () => {
            const emoji = btn.dataset.emoji;
            player.avatar_emoji = emoji;
            await WiseXP.updateProfile({ avatarEmoji: emoji });
            renderModal();
          };
        });
      };

      renderModal();
      document.body.appendChild(modal);
    },

    /**
     * Get shop items.
     */
    getShopItems: async function () {
      return await api('shop_items', 'GET', null, '?order=price.asc&select=*') || [];
    },

    /**
     * Buy an item from the shop.
     * @returns {{ success, message, item }}
     */
    buyItem: async function (itemId) {
      if (!playerId) return { success: false, message: 'Not initialized' };
      const player = await WiseXP.getStats();
      if (!player) return { success: false, message: 'Player not found' };

      const items = await api('shop_items', 'GET', null, `?id=eq.${itemId}&select=*`);
      if (!items || !items[0]) return { success: false, message: 'Item not found' };
      const item = items[0];

      if ((player.coins || 0) < item.price) return { success: false, message: 'コインが足りません' };

      // Deduct coins
      const newCoins = player.coins - item.price;
      await api('players', 'PATCH', { coins: newCoins }, `?id=eq.${playerId}`);

      // Add to inventory (upsert: increase quantity if exists)
      const existing = await api('player_inventory', 'GET', null, `?player_id=eq.${playerId}&item_id=eq.${itemId}&select=id,quantity`);
      if (existing && existing.length > 0) {
        await api('player_inventory', 'PATCH', { quantity: existing[0].quantity + 1 }, `?id=eq.${existing[0].id}`);
      } else {
        await api('player_inventory', 'POST', { player_id: playerId, item_id: itemId });
      }

      // Log transaction
      await api('coin_transactions', 'POST', { player_id: playerId, amount: -item.price, reason: 'purchase', details: { item_id: itemId } });

      // Update widget
      const updated = await WiseXP.getStats();
      if (updated) renderWidget(updated);

      return { success: true, message: `${item.name_ja}を購入しました！`, item };
    },

    /**
     * Get player's inventory.
     */
    getInventory: async function () {
      if (!playerId) return [];
      return await api('player_inventory', 'GET', null, `?player_id=eq.${playerId}&select=*,shop_items(*)`) || [];
    },

    /**
     * Get player's coin balance.
     */
    getCoins: async function () {
      const player = await WiseXP.getStats();
      return player ? (player.coins || 0) : 0;
    },

    /** Get the player ID */
    getPlayerId: () => playerId,

    /** Check if initialized */
    isInitialized: () => initialized
  };

  // Make widget clickable to show profile
  const origRenderWidget = renderWidget;
  renderWidget = (player) => {
    origRenderWidget(player);
    const widget = document.getElementById('wise-xp-widget');
    if (widget) widget.onclick = () => WiseXP.showProfile();
  };

  // Expose globally
  root.WiseXP = WiseXP;

})(typeof window !== 'undefined' ? window : globalThis);
