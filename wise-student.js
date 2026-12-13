/**
 * WISE 生徒えらび（wise-student.js）
 *
 * 教室の共通パスワードでログインしたあと、名簿から自分の名前をえらび、
 * 誕生日（月・日）で本人かを確かめる。合っていれば、その端末の学習記録が本人のものになる。
 *
 * - 名簿と照合はサーバー（learning-report）だけが持つ。誕生日はこのページには届かない。
 * - えらんだ生徒は localStorage の wise_student に、記録先は wise_xp_player_id に入る。
 * - 別ドメインのゲームへのリンクには ?wsp=記録先のID を付けて引きつぐ（wise-xp.js が受け取る）。
 */
(function () {
  'use strict';
  if (window.WiseStudent) return;

  var SUPABASE_URL = 'https://nrkhfkxzfaycehaxfdek.supabase.co';
  var SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5ya2hma3h6ZmF5Y2VoYXhmZGVrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkyNjY0MTEsImV4cCI6MjA5NDg0MjQxMX0.-GC_51aIDQGleMaWqa4Q7Y6qSynZiVZcSWnSYOMHfZw';
  var STUDENT_EMAIL = 'students@wise-englishclub.com';
  var AUTH_KEY = 'sb-nrkhfkxzfaycehaxfdek-auth-token';
  var STUDENT_KEY = 'wise_student';
  var PLAYER_KEY = 'wise_xp_player_id';
  var LATER_KEY = 'wise_student_later';
  var GAME_HOST = /-winniek75s-projects\.vercel\.app$/i;
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // ---- 保存場所（使えない環境でも落ちないように） ----
  var mem = {};
  function store(kind) { try { return kind === 's' ? window.sessionStorage : window.localStorage; } catch (e) { return null; } }
  function get(k, kind) { try { var s = store(kind); return s ? s.getItem(k) : (mem[k] || null); } catch (e) { return mem[k] || null; } }
  function set(k, v, kind) { try { var s = store(kind); if (s) s.setItem(k, v); else mem[k] = v; } catch (e) { mem[k] = v; } }
  function del(k, kind) { try { var s = store(kind); if (s) s.removeItem(k); } catch (e) { /* 何もしない */ } delete mem[k]; }

  // ---- ログインのようす ----
  // トップページでは、ページ自身の Supabase クライアント（sb）からログイン状態を直接もらう。
  // Cookie やサイトデータを止めている端末では localStorage にログイン情報が残らないため。
  var live = null, liveOn = false, hooked = false;
  function toSess(v) {
    if (!v || !v.access_token || !v.user) return null;
    return { token: v.access_token, email: v.user.email || '', exp: (v.expires_at || 0) * 1000 };
  }
  function hookPage() {
    if (hooked) return;
    var c = null;
    try { c = (typeof sb !== 'undefined' && sb && sb.auth && typeof sb.auth.onAuthStateChange === 'function') ? sb : null; } catch (e) { c = null; }
    if (!c) return;
    hooked = true;
    try {
      // この中では Supabase の機能を呼ばない（呼ぶと固まることがある）。値を控えて、あとで描き直すだけ
      c.auth.onAuthStateChange(function (ev, session) {
        live = toSess(session); liveOn = true;
        setTimeout(tick, 0);
      });
    } catch (e) { hooked = false; }
  }
  function readSession() {
    if (liveOn) return live;
    try {
      var raw = get(AUTH_KEY);
      if (!raw) return null;
      var v = JSON.parse(raw);
      if (v && v.currentSession) v = v.currentSession;
      return toSess(v);
    } catch (e) { return null; }
  }
  function current() {
    try {
      var v = JSON.parse(get(STUDENT_KEY) || 'null');
      return v && UUID.test(v.id) && UUID.test(v.player_id) && typeof v.name === 'string' ? v : null;
    } catch (e) { return null; }
  }
  function forget() {
    var c = current();
    if (c && get(PLAYER_KEY) === c.player_id) del(PLAYER_KEY);
    del(STUDENT_KEY);
  }

  function api(body) {
    return fetch(SUPABASE_URL + '/functions/v1/learning-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY },
      body: JSON.stringify(body)
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d }; }); });
  }

  // ---- 見た目 ----
  var CSS = '' +
    '.wst-back{position:fixed;inset:0;z-index:2147483000;background:rgba(30,27,75,.55);display:flex;align-items:center;justify-content:center;padding:16px;font-family:"Hiragino Maru Gothic ProN","Zen Maru Gothic","M PLUS Rounded 1c","Hiragino Sans",sans-serif;-webkit-text-size-adjust:100%}' +
    '.wst-card{background:#FFFBEB;color:#1E1B4B;width:100%;max-width:520px;max-height:92vh;overflow:auto;border:4px solid #1E1B4B;border-radius:26px;box-shadow:0 8px 0 #1E1B4B;padding:22px 18px 18px;box-sizing:border-box}' +
    '.wst-card *{box-sizing:border-box}' +
    '.wst-h{font-size:24px;font-weight:900;margin:0 0 4px;text-align:center;line-height:1.35}' +
    '.wst-p{font-size:15px;font-weight:700;margin:0 0 14px;text-align:center;color:#4338CA;line-height:1.6}' +
    '.wst-cls{font-size:13px;font-weight:900;color:#fff;background:#1E1B4B;display:inline-block;border-radius:999px;padding:3px 12px;margin:12px 0 8px}' +
    '.wst-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:8px}' +
    '.wst-grid.n{grid-template-columns:repeat(4,1fr)}.wst-grid.d{grid-template-columns:repeat(7,1fr);gap:6px}' +
    '.wst-b{appearance:none;font:inherit;font-size:17px;font-weight:900;color:#1E1B4B;background:#fff;border:3px solid #1E1B4B;border-radius:14px;box-shadow:0 4px 0 #1E1B4B;padding:12px 6px;min-height:52px;cursor:pointer;line-height:1.2;word-break:break-all}' +
    '.wst-b:active{transform:translateY(3px);box-shadow:0 1px 0 #1E1B4B}' +
    '.wst-b:focus-visible{outline:4px solid #F59E0B;outline-offset:2px}' +
    '.wst-b.y{background:#FDE047}.wst-b.g{background:#A7F3D0}.wst-b.p{background:#FBCFE8}.wst-b.c{background:#BAE6FD}' +
    '.wst-grid.d .wst-b{padding:8px 0;min-height:44px;font-size:16px;border-radius:12px}' +
    '.wst-b[disabled]{opacity:.5;cursor:default}' +
    '.wst-pick{display:flex;gap:8px;justify-content:center;align-items:center;margin:0 0 12px;font-size:20px;font-weight:900}' +
    '.wst-box{min-width:64px;text-align:center;background:#fff;border:3px dashed #1E1B4B;border-radius:12px;padding:6px 10px}' +
    '.wst-box.on{border-style:solid;background:#FDE047}' +
    '.wst-msg{min-height:1.6em;margin:12px 0 0;text-align:center;font-size:15px;font-weight:900;color:#BE123C;line-height:1.6}' +
    '.wst-msg.ok{color:#047857;font-size:20px}' +
    '.wst-foot{display:flex;justify-content:space-between;gap:10px;margin-top:14px;flex-wrap:wrap}' +
    '.wst-l{appearance:none;font:inherit;font-size:14px;font-weight:800;color:#4338CA;background:none;border:0;padding:8px 4px;text-decoration:underline;cursor:pointer}' +
    '.wst-chip{position:fixed;left:10px;bottom:10px;z-index:2147482000;display:flex;align-items:center;gap:8px;background:#FDE047;color:#1E1B4B;border:3px solid #1E1B4B;border-radius:999px;box-shadow:0 3px 0 #1E1B4B;padding:5px 6px 5px 12px;font-family:"Hiragino Maru Gothic ProN","Zen Maru Gothic","M PLUS Rounded 1c","Hiragino Sans",sans-serif;font-size:14px;font-weight:900;max-width:calc(100vw - 20px);line-height:1.2}' +
    '.wst-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.wst-chip button,.wst-chip a{appearance:none;font:inherit;font-size:12px;font-weight:900;color:#1E1B4B;background:#fff;border:2px solid #1E1B4B;border-radius:999px;padding:5px 10px;cursor:pointer;text-decoration:none;white-space:nowrap}' +
    '@media print{.wst-chip,.wst-back{display:none}}';
  var COLORS = ['y', 'g', 'p', 'c'];

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function button(cls, text, onClick) {
    var b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  function ensureCss() {
    if (document.getElementById('wst-css')) return;
    var st = el('style');
    st.id = 'wst-css';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  // ---- 下のすみの名札 ----
  var chip = null, chipKey = '';
  function showChip(mode, name) {
    var key = mode + ':' + (name || '');
    if (chip && chipKey === key) return;
    hideChip();
    ensureCss();
    chip = el('div', 'wst-chip');
    chipKey = key;
    if (mode === 'who') {
      chip.appendChild(el('span', '', '🙂 ' + name + ' さん'));
      chip.appendChild(button('', 'ちがう人', function () { forget(); del(LATER_KEY, 's'); tick(); }));
    } else if (mode === 'pick') {
      chip.appendChild(el('span', '', '🙂 だれかな？'));
      chip.appendChild(button('', 'なまえをえらぶ', function () {
        del(LATER_KEY, 's');
        var s = readSession();
        if (s) openPicker(s, true);
        tick();
      }));
    } else {
      chip.appendChild(el('span', '', '🙂 だれかな？'));
      var a = el('a', '', 'なまえをえらぶ');
      a.href = '/';
      chip.appendChild(a);
    }
    document.body.appendChild(chip);
  }
  function hideChip() { if (chip) { chip.remove(); chip = null; chipKey = ''; } }

  // ---- 名前えらびの画面 ----
  var back = null, roster = null, rosterAt = 0, loading = false, failAt = 0, failToken = '';
  function closePicker() { if (back) { back.remove(); back = null; } }

  function openPicker(sess, byHand) {
    if (back || loading) return;
    if (byHand) { failAt = 0; failToken = ''; }
    // 名簿は5分おぼえておく
    if (roster && Date.now() - rosterAt < 300000 && roster.students.length) return drawNames(sess);
    // うまくいかなかったあとは、すぐにはくり返さない。
    // ログインが切れている（401）ときは、ログインしなおすまで待つ。ほかの失敗は1分おく。
    if (failAt && (failToken ? failToken === sess.token : Date.now() - failAt < 60000)) return;
    loading = true;
    api({ action: 'student', op: 'roster', jwt: sess.token }).then(function (r) {
      loading = false;
      if (r.status !== 200 || !r.data.students) {
        failAt = Date.now(); failToken = r.status === 401 ? sess.token : '';
        if (byHand) drawTrouble(sess, 'S' + r.status);
        tick();
        return;
      }
      failAt = 0; failToken = '';
      roster = r.data; rosterAt = Date.now();
      // まだ名簿に誕生日が入っていないあいだは、何も出さない
      if (!roster.students.length) {
        set(LATER_KEY, 'empty', 's');
        if (byHand) drawTrouble(sess, 'E0');
        return;
      }
      if (!current() && readSession()) drawNames(sess);
    }).catch(function () {
      loading = false; failAt = Date.now(); failToken = '';
      if (byHand) drawTrouble(sess, 'N0');
      tick();
    });
  }

  function frame() {
    ensureCss();
    closePicker();
    back = el('div', 'wst-back');
    back.setAttribute('role', 'dialog');
    back.setAttribute('aria-modal', 'true');
    back.setAttribute('aria-label', 'なまえをえらぶ');
    var card = el('div', 'wst-card');
    back.appendChild(card);
    document.body.appendChild(back);
    return card;
  }

  function drawNames(sess) {
    var card = frame();
    card.appendChild(el('h2', 'wst-h', 'だれが べんきょうする？'));
    card.appendChild(el('p', 'wst-p', 'じぶんの なまえを おしてね'));
    var groups = roster.classes.map(function (c) { return { name: c.name, list: roster.students.filter(function (s) { return s.class_id === c.id; }) }; });
    var known = {};
    roster.classes.forEach(function (c) { known[c.id] = true; });
    groups.push({ name: groups.length ? 'そのほか' : '', list: roster.students.filter(function (s) { return !known[s.class_id]; }) });
    var n = 0;
    groups.forEach(function (g) {
      if (!g.list.length) return;
      if (g.name) card.appendChild(el('div', 'wst-cls', g.name));
      var grid = el('div', 'wst-grid');
      g.list.forEach(function (s) {
        grid.appendChild(button('wst-b ' + COLORS[n++ % COLORS.length], s.name, function () { drawBirthday(sess, s, null, ''); }));
      });
      card.appendChild(grid);
    });
    var foot = el('div', 'wst-foot');
    foot.appendChild(el('span', 'wst-l', ''));
    foot.appendChild(button('wst-l', 'なまえが ないとき・あとでえらぶ', function () { set(LATER_KEY, '1', 's'); closePicker(); tick(); }));
    card.appendChild(foot);
    var first = card.querySelector('.wst-b');
    if (first) first.focus();
  }

  function drawBirthday(sess, s, month, message) {
    var card = frame();
    card.appendChild(el('h2', 'wst-h', s.name + ' さん'));
    card.appendChild(el('p', 'wst-p', month ? 'たんじょうびは なんにち？' : 'たんじょうびは なんがつ？'));
    var pick = el('div', 'wst-pick');
    pick.appendChild(el('span', 'wst-box' + (month ? ' on' : ''), month ? month + 'がつ' : '？がつ'));
    pick.appendChild(el('span', 'wst-box', '？にち'));
    card.appendChild(pick);
    var msg = el('p', 'wst-msg', message || '');
    msg.setAttribute('role', 'status');
    var grid = el('div', 'wst-grid ' + (month ? 'd' : 'n'));
    var max = month ? [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] : 12;
    for (var i = 1; i <= max; i++) (function (v) {
      grid.appendChild(button('wst-b ' + (month ? '' : COLORS[(v - 1) % COLORS.length]), String(v), function () {
        if (!month) return drawBirthday(sess, s, v, '');
        pick.lastChild.textContent = v + 'にち';
        pick.lastChild.className = 'wst-box on';
        check(sess, s, month, v, grid, msg);
      }));
    })(i);
    card.appendChild(grid);
    card.appendChild(msg);
    var foot = el('div', 'wst-foot');
    foot.appendChild(button('wst-l', '← なまえを えらびなおす', function () { drawNames(sess); }));
    if (month) foot.appendChild(button('wst-l', 'つきを えらびなおす', function () { drawBirthday(sess, s, null, ''); }));
    card.appendChild(foot);
    var first = grid.querySelector('.wst-b');
    if (first) first.focus();
  }

  function check(sess, s, month, day, grid, msg) {
    var btns = grid.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = true;
    msg.className = 'wst-msg';
    msg.textContent = 'たしかめているよ…';
    var live = readSession() || sess;
    var mmdd = ('0' + month).slice(-2) + ('0' + day).slice(-2);
    api({ action: 'student', op: 'enter', jwt: live.token, student_id: s.id, mmdd: mmdd }).then(function (r) {
      if (r.status === 200 && r.data.student && UUID.test(r.data.student.player_id)) {
        var st = r.data.student;
        set(STUDENT_KEY, JSON.stringify({ id: st.id, name: st.name, player_id: st.player_id }));
        set(PLAYER_KEY, st.player_id);
        del(LATER_KEY, 's');
        msg.className = 'wst-msg ok';
        msg.textContent = 'ようこそ、' + st.name + ' さん！';
        try { window.dispatchEvent(new CustomEvent('wise-student-change', { detail: st })); } catch (e) { /* 古いブラウザ */ }
        setTimeout(function () { closePicker(); tick(); }, 1100);
      } else if (r.status === 401 && r.data.error === 'wrong') {
        drawBirthday(sess, s, null, 'ちがうみたい。もういちど やってみよう（あと ' + r.data.left + ' かい）');
      } else if (r.status === 429) {
        drawLocked(sess, s, r.data.wait_min || 10);
      } else if (r.status === 401) {
        drawBirthday(sess, s, null, 'ログインが きれたみたい。ページを ひらきなおしてね');
      } else {
        drawBirthday(sess, s, null, 'うまく つながらなかったよ。もういちど やってみてね');
      }
    }).catch(function () {
      drawBirthday(sess, s, null, 'うまく つながらなかったよ。もういちど やってみてね');
    });
  }

  function drawTrouble(sess, code) {
    var card = frame();
    card.appendChild(el('h2', 'wst-h', code === 'E0' ? 'まだ なまえが ないよ' : 'めいぼを よみこめなかったよ'));
    card.appendChild(el('p', 'wst-p', code === 'E0'
      ? 'せんせいが なまえと たんじょうびを とうろくすると、ここに でてくるよ。'
      : 'ページを ひらきなおして、もういちど ログインしてみてね。なおらないときは せんせいに つたえてね。（' + code + '）'));
    var foot = el('div', 'wst-foot');
    foot.appendChild(el('span', 'wst-l', ''));
    foot.appendChild(button('wst-l', 'とじる', function () { set(LATER_KEY, '1', 's'); closePicker(); tick(); }));
    card.appendChild(foot);
  }

  function drawLocked(sess, s, min) {
    var card = frame();
    card.appendChild(el('h2', 'wst-h', 'すこし おやすみ'));
    card.appendChild(el('p', 'wst-p', s.name + ' さんは、あと ' + min + ' ぷんくらい えらべないよ。わからないときは せんせいに きいてね。'));
    var foot = el('div', 'wst-foot');
    foot.appendChild(button('wst-l', '← なまえを えらびなおす', function () { drawNames(sess); }));
    card.appendChild(foot);
  }

  // ---- 別ドメインのゲームへ、だれの記録かを引きつぐ ----
  function gameUrl(url) {
    var c = current();
    if (!c) return url;
    try {
      var u = new URL(String(url), window.location.href);
      if (!GAME_HOST.test(u.hostname)) return url;
      u.searchParams.set('wsp', c.player_id);
      return u.toString();
    } catch (e) { return url; }
  }
  function onLink(e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var next = gameUrl(a.href);
    if (next !== a.href) a.href = next;
  }
  document.addEventListener('click', onLink, true);
  document.addEventListener('auxclick', onLink, true);
  document.addEventListener('contextmenu', onLink, true);
  var rawOpen = window.open;
  if (typeof rawOpen === 'function') {
    window.open = function (url) {
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string' || url instanceof URL) args[0] = gameUrl(url);
      return rawOpen.apply(window, args);
    };
  }

  // ---- いまのようすに合わせて出しわける ----
  function tick() {
    if (!document.body) return;
    hookPage();
    var sess = readSession();
    var isStudent = !!sess && sess.email === STUDENT_EMAIL;
    var cur = current();
    if (!isStudent) {
      // ログアウトしたら、次の人の記録がまざらないように忘れる
      if (cur) forget();
      closePicker(); hideChip();
      return;
    }
    if (cur) {
      if (get(PLAYER_KEY) !== cur.player_id) set(PLAYER_KEY, cur.player_id);
      if (!back) showChip('who', cur.name);
      return;
    }
    if (back) { hideChip(); return; }
    var fresh = sess.exp > Date.now() + 10000;
    // まだ名前をえらんでいない生徒には、いつも名札を出しておく（押すと名前えらびが開く）
    showChip(fresh || window.location.pathname === '/' ? 'pick' : 'home');
    if (fresh && !get(LATER_KEY, 's')) openPicker(sess);
  }

  window.WiseStudent = { current: current, gameUrl: gameUrl, refresh: tick };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick);
  else tick();
  setInterval(tick, 1500);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') tick(); });
})();
