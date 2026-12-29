/**
 * WISE 生徒えらび（wise-student.js）
 *
 * 教室の共通パスワードでログインしたあと（WISE教室）、または先生の「教室コード」（6文字）を入れたあと（講師プランの先生の生徒）、
 * 自分の下の名前をひらがなで入れて（苗字つきでも通る）、誕生日（月・日）をえらぶ。名簿と合えば、その端末の学習記録が本人のものになる。
 * 教室コードは ?class=コード のリンクで開いても入る。WiseStudent.openCode() でも開ける。
 *
 * - 名前の画面が自動で出るのは、教室のログインのあと1度だけ。あとは左下の名札から開く。
 * - 名簿と照合はサーバー（learning-report）だけが持つ。名簿の一覧も誕生日も、このページには届かない。
 * - えらんだ生徒は localStorage の wise_student に、記録先は wise_xp_player_id に入る。
 * - 先生が出した宿題があれば、左下の名札に「しゅくだい」ボタンを出す。ページに <div data-wise-homework></div> があれば、そこにも一覧を出す。
 *   どこまで進んだかは、サーバーがゲームの記録から数える（wise-xp.js の reportGame など）。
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
  var ASKED_KEY = 'wise_student_asked';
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
  /**
   * 名前の画面を自動で出してよいログインなら、その番号を返す（だめなら ''）。
   * - session_id はログインごとに変わり、ログインが続くあいだは同じ。1回のログインで1度だけ出すために使う。
   * - 前からログインしたままの端末（更新ずみのトークン）では出さない。ログインの時刻 amr と発行の時刻 iat で見分ける。
   */
  function newLogin(sess) {
    try {
      var b = sess.token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      var v = JSON.parse(atob(b + '==='.slice((b.length + 3) % 4)));
      var at = 0;
      (v.amr || []).forEach(function (m) { if (m && m.timestamp > at) at = m.timestamp; });
      return v.session_id && at && v.iat - at < 60 ? String(v.session_id) : '';
    } catch (e) { return ''; }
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
    '.wst-h{font-size:24px;font-weight:900;margin:0 0 4px;text-align:center;line-height:1.35;word-break:keep-all}' +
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
    '.wst-in{display:block;width:100%;font:inherit;font-size:24px;font-weight:900;color:#1E1B4B;background:#fff;border:3px solid #1E1B4B;border-radius:14px;padding:12px 14px;margin:0 0 12px;text-align:center}' +
    '.wst-in:focus{outline:4px solid #F59E0B;outline-offset:2px}' +
    '.wst-go{display:block;width:100%;font-size:20px;background:#FDE047}' +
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
    '.wst-chip .wst-hw{background:#EA2478;color:#fff}.wst-chip .wst-hw.done{background:#047857}' +
    '.wst-home{box-sizing:border-box;max-width:680px;margin:18px auto;padding:18px 16px;background:#FFFBEB;color:#1E1B4B;border:4px solid #1E1B4B;border-radius:26px;box-shadow:0 8px 0 #1E1B4B;font-family:"Hiragino Maru Gothic ProN","Zen Maru Gothic","M PLUS Rounded 1c","Hiragino Sans",sans-serif;text-align:left}' +
    '.wst-home *{box-sizing:border-box}' +
    '.wst-hws{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:10px}' +
    '.wst-hws li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;align-items:center;background:#fff;border:3px solid #1E1B4B;border-radius:18px;padding:12px 14px;margin:0}' +
    '.wst-hws li.ok{background:#D1FAE5}' +
    '.wst-hws b{font-size:18px;font-weight:900;line-height:1.35}' +
    '.wst-hws small{display:block;font-size:14px;font-weight:700;line-height:1.5;color:#1E1B4B}' +
    '.wst-hws small.due{color:#BE123C;font-weight:900}' +
    '.wst-go2{font-size:16px;font-weight:900;color:#fff;background:#EA2478;border-radius:999px;padding:12px 18px;text-decoration:none;white-space:nowrap;line-height:1.2}' +
    '.wst-go2.again{background:#fff;color:#1E1B4B;border:2px solid #1E1B4B;padding:10px 16px}' +
    '.wst-go2:focus-visible{outline:4px solid #F59E0B;outline-offset:2px}' +
    '.wst-bar{grid-column:1/-1;display:flex;align-items:center;gap:10px;font-size:14px;font-weight:900}' +
    '.wst-bar i{flex:1;height:14px;border-radius:999px;background:#E5E7EB;overflow:hidden}' +
    '.wst-bar i u{display:block;height:100%;background:#10B981;border-radius:999px}' +
    '@media print{.wst-chip,.wst-back,.wst-home{display:none}}';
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
    var hw = mode === 'who' && homework.length ? homework.filter(function (h) { return !h.ok; }).length : -1;
    var key = mode + ':' + (name || '') + ':' + hw;
    if (chip && chipKey === key) return;
    hideChip();
    ensureCss();
    chip = el('div', 'wst-chip');
    chipKey = key;
    if (mode === 'who') {
      chip.appendChild(el('span', '', '🙂 ' + name + ' さん'));
      if (hw >= 0) chip.appendChild(button('wst-hw' + (hw ? '' : ' done'), hw ? 'しゅくだい ' + hw : 'しゅくだい ◎', openHomework));
      chip.appendChild(button('', 'ちがう人', function () { var c = current(); var s = readSession(); forget(); if (c && c.via === 'code') openCode(c.code); else if (s) openPicker(s); tick(); }));
    } else if (mode === 'pick') {
      chip.appendChild(el('span', '', '🙂 だれかな？'));
      chip.appendChild(button('', 'なまえをいれる', function () {
        var s = readSession();
        if (s) openPicker(s);
        tick();
      }));
    } else {
      chip.appendChild(el('span', '', '🙂 だれかな？'));
      var a = el('a', '', 'なまえをいれる');
      a.href = '/';
      chip.appendChild(a);
    }
    document.body.appendChild(chip);
  }
  function hideChip() { if (chip) { chip.remove(); chip = null; chipKey = ''; } }

  // ---- 宿題 ----
  var homework = [], hwFor = '', hwAt = 0, hwBusy = false, hwSeq = 0;
  /** いまの生徒の宿題を読む。5分ごと、またはページに戻ってきたときに読み直す */
  function loadHomework(cur) {
    if (hwFor !== cur.id) {
      hwFor = cur.id; hwAt = 0; hwBusy = false; hwSeq++; homework = []; drawHomework();
      // ほかのページ（ゲーム）から来たばかりのときは、記録が届くのを待ってもう1度
      if (document.referrer) setTimeout(function () { if (hwFor) { hwAt = 0; tick(); } }, 4000);
    }
    if (hwBusy || document.visibilityState === 'hidden' || Date.now() - hwAt < 300000) return;
    hwBusy = true;
    var seq = ++hwSeq;
    api({ action: 'student', op: 'homework', student_id: cur.id, player_id: cur.player_id }).then(function (r) {
      if (seq !== hwSeq) return;
      hwBusy = false; hwAt = Date.now();
      // 読めなかったときは、前に読めた宿題をそのまま出しておく
      if (r.status === 200 && Array.isArray(r.data.homework)) { homework = r.data.homework; drawHomework(); tick(); }
    }).catch(function () { if (seq === hwSeq) { hwBusy = false; hwAt = Date.now(); } });
  }
  function clearHomework() { if (hwFor) { hwFor = ''; hwSeq++; hwBusy = false; homework = []; drawHomework(); } }
  /** ゲームから戻ってきたら読み直す。記録が届くのが少しおくれることがあるので、4秒後にもう1度 */
  function refreshHomework() {
    if (!hwFor) return;
    hwAt = 0; tick();
    setTimeout(function () { if (hwFor) { hwAt = 0; tick(); } }, 4000);
  }
  function dueText(due) {
    var p = String(due).split('-');
    var today = Math.floor((Date.now() + 32400000) / 86400000); // 日本時間の何日目
    var left = Math.floor(Date.UTC(+p[0], p[1] - 1, +p[2]) / 86400000) - today;
    var day = '日月火水木金土'.charAt(new Date(Date.UTC(+p[0], p[1] - 1, +p[2])).getUTCDay());
    return { text: left <= 0 ? 'きょうまで' : left === 1 ? 'あしたまで' : (+p[1]) + 'がつ' + (+p[2]) + 'にち（' + day + '）まで', soon: left <= 1 };
  }
  function homeworkList() {
    var ul = el('ul', 'wst-hws');
    // まだのものを先に
    homework.slice().sort(function (a, b) { return (a.ok ? 1 : 0) - (b.ok ? 1 : 0); }).forEach(function (h) {
      var unit = h.unit === 'minutes' ? 'ふん' : 'かい';
      var done = Math.min(h.done || 0, h.amount), due = dueText(h.due_on);
      var li = el('li', h.ok ? 'ok' : '');
      var tx = el('div');
      tx.appendChild(el('b', '', h.name));
      tx.appendChild(el('small', '', h.amount + unit + ' やろう' + (h.unit === 'times' && h.round ? '（' + h.round + 'もんで 1かい）' : '')));
      if (h.note) tx.appendChild(el('small', '', 'せんせいから：' + h.note));
      tx.appendChild(el('small', due.soon && !h.ok ? 'due' : '', due.text));
      li.appendChild(tx);
      var a = el('a', 'wst-go2' + (h.ok ? ' again' : ''), h.ok ? 'もういちど' : 'あそぶ');
      a.href = '/learn/play/?g=' + encodeURIComponent(h.game_id);
      a.setAttribute('aria-label', h.name + 'を ' + a.textContent);
      li.appendChild(a);
      var bar = el('div', 'wst-bar'), i = el('i'), u = el('u');
      u.style.width = Math.round(done / h.amount * 100) + '%';
      i.appendChild(u); bar.appendChild(i);
      bar.appendChild(el('span', '', h.ok ? '◎ できた！' : done + ' / ' + h.amount + unit));
      li.appendChild(bar);
      ul.appendChild(li);
    });
    return ul;
  }
  function homeworkLead() {
    var left = homework.filter(function (h) { return !h.ok; }).length;
    return left ? 'あと ' + left + 'こ' : 'ぜんぶ できたよ！ すごい！';
  }
  /** ページの中の一覧（<div data-wise-homework></div> のところ） */
  function drawHomework() {
    // 名札から開いた一覧が出ていれば、それも新しくする
    var open = back && back.querySelector('.wst-hws');
    if (open && homework.length) {
      open.parentNode.querySelector('.wst-p').textContent = homeworkLead();
      open.parentNode.replaceChild(homeworkList(), open);
    } else if (open) closePicker();
    var spots = document.querySelectorAll('[data-wise-homework]');
    for (var i = 0; i < spots.length; i++) {
      spots[i].textContent = '';
      if (!homework.length) continue;
      ensureCss();
      var box = el('section', 'wst-home');
      box.setAttribute('aria-label', 'しゅくだい');
      box.appendChild(el('h2', 'wst-h', 'しゅくだい'));
      box.appendChild(el('p', 'wst-p', homeworkLead())).style.margin = '0';
      box.appendChild(homeworkList());
      spots[i].appendChild(box);
    }
  }
  /** 名札のボタンから開く一覧 */
  function openHomework() {
    var card = frame('しゅくだい');
    card.appendChild(el('h2', 'wst-h', 'しゅくだい'));
    card.appendChild(el('p', 'wst-p', homeworkLead())).style.margin = '0';
    card.appendChild(homeworkList());
    var foot = el('div', 'wst-foot');
    foot.appendChild(el('span', 'wst-l', ''));
    var close = button('wst-l', 'とじる', function () { closePicker(); tick(); });
    foot.appendChild(close);
    card.appendChild(foot);
    close.focus();
    refreshHomework();
  }

  // ---- 名前を入れる画面 ----
  var back = null, busy = false, typed = '', codeMode = false;
  function closePicker() { if (back) { back.remove(); back = null; } }

  function openPicker(sess) {
    if (back) return;
    drawName(sess, '');
  }

  function frame(label) {
    ensureCss();
    closePicker();
    back = el('div', 'wst-back');
    back.setAttribute('role', 'dialog');
    back.setAttribute('aria-modal', 'true');
    back.setAttribute('aria-label', label || 'なまえをいれる');
    var card = el('div', 'wst-card');
    back.appendChild(card);
    document.body.appendChild(back);
    return card;
  }

  function drawName(sess, message) {
    codeMode = !!sess.code;
    var card = frame();
    card.appendChild(el('h2', 'wst-h', 'だれが べんきょうする？'));
    card.appendChild(el('p', 'wst-p', 'したの なまえだけ ひらがなで いれてね'));
    var form = el('form');
    var input = el('input', 'wst-in');
    input.type = 'text';
    input.value = typed;
    input.placeholder = 'れい：ゆい';
    input.maxLength = 40;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('aria-label', 'なまえ（ひらがな）');
    form.appendChild(input);
    var go = el('button', 'wst-b wst-go', 'つぎへ →');
    go.type = 'submit';
    form.appendChild(go);
    var msg = el('p', 'wst-msg', message || '');
    msg.setAttribute('role', 'status');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = input.value.normalize ? input.value.normalize('NFKC').trim() : input.value.trim();
      if (!v) { msg.textContent = 'なまえを いれてね'; input.focus(); return; }
      typed = v;
      drawBirthday(sess, v, null, '');
    });
    card.appendChild(form);
    card.appendChild(msg);
    var foot = el('div', 'wst-foot');
    if (sess.code) foot.appendChild(button('wst-l', '← コードを いれなおす', function () { typed = ''; drawCode(''); }));
    else foot.appendChild(el('span', 'wst-l', ''));
    foot.appendChild(button('wst-l', 'あとで いれる', function () { closePicker(); tick(); }));
    card.appendChild(foot);
    setTimeout(function () { try { input.focus(); } catch (e) { /* 何もしない */ } }, 0);
  }

  /** 教室コード（先生ごとの6文字）を入れる画面 */
  function drawCode(message, value) {
    codeMode = true;
    var card = frame();
    card.appendChild(el('h2', 'wst-h', 'きょうしつコードを いれてね'));
    card.appendChild(el('p', 'wst-p', 'せんせいに おしえてもらった 6もじ'));
    var form = el('form');
    var input = el('input', 'wst-in');
    input.type = 'text';
    input.value = value || '';
    input.placeholder = 'れい：K7M4QP';
    input.maxLength = 8;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'characters');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('aria-label', 'きょうしつコード（6もじ）');
    input.style.letterSpacing = '.2em';
    form.appendChild(input);
    var go = el('button', 'wst-b wst-go', 'つぎへ →');
    go.type = 'submit';
    form.appendChild(go);
    var msg = el('p', 'wst-msg', message || '');
    msg.setAttribute('role', 'status');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      var v = (input.value.normalize ? input.value.normalize('NFKC') : input.value).toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (v.length !== 6) { msg.textContent = '6もじ いれてね'; input.focus(); return; }
      busy = true; go.disabled = true;
      msg.className = 'wst-msg'; msg.textContent = 'たしかめているよ…';
      api({ action: 'student', op: 'code', code: v }).then(function (r) {
        busy = false;
        if (r.status === 200) { typed = ''; drawName({ code: v }, ''); }
        else if (r.status === 429) drawLocked({ code: v }, 60);
        else drawCode(r.status === 404 ? 'コードが ちがうみたい。せんせいに きいてね' : 'うまく つながらなかったよ（S' + r.status + '）', v);
      }).catch(function () { busy = false; drawCode('うまく つながらなかったよ。もういちど やってみてね', v); });
    });
    card.appendChild(form);
    card.appendChild(msg);
    var foot = el('div', 'wst-foot');
    foot.appendChild(el('span', 'wst-p', ''));
    foot.appendChild(button('wst-l', 'とじる', function () { closePicker(); tick(); }));
    card.appendChild(foot);
    var note = el('p', 'wst-p', 'WISE教室の せいとは、いつもの きょうしつパスワードで はいってね');
    note.style.cssText = 'font-size:12px;margin:12px 0 0;color:#4B5563';
    card.appendChild(note);
    setTimeout(function () { try { input.focus(); } catch (e) { /* 何もしない */ } }, 0);
  }

  function drawBirthday(sess, name, month, message) {
    codeMode = !!sess.code;
    var card = frame();
    card.appendChild(el('h2', 'wst-h', name + ' さん'));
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
        if (!month) return drawBirthday(sess, name, v, '');
        pick.lastChild.textContent = v + 'にち';
        pick.lastChild.className = 'wst-box on';
        check(sess, name, month, v, grid, msg);
      }));
    })(i);
    card.appendChild(grid);
    card.appendChild(msg);
    var foot = el('div', 'wst-foot');
    foot.appendChild(button('wst-l', '← なまえを なおす', function () { drawName(sess, ''); }));
    if (month) foot.appendChild(button('wst-l', 'つきを えらびなおす', function () { drawBirthday(sess, name, null, ''); }));
    card.appendChild(foot);
    var first = grid.querySelector('.wst-b');
    if (first) first.focus();
  }

  function check(sess, name, month, day, grid, msg) {
    if (busy) return;
    busy = true;
    var btns = grid.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = true;
    msg.className = 'wst-msg';
    msg.textContent = 'たしかめているよ…';
    var mmdd = ('0' + month).slice(-2) + ('0' + day).slice(-2);
    var body = { action: 'student', op: 'find', name: name, mmdd: mmdd };
    if (sess.code) body.code = sess.code; else body.jwt = (readSession() || sess).token;
    api(body).then(function (r) {
      busy = false;
      if (r.status === 200 && r.data.student && UUID.test(r.data.student.player_id)) {
        var st = r.data.student;
        typed = '';
        var saved = { id: st.id, name: st.name, player_id: st.player_id };
        if (sess.code) { saved.via = 'code'; saved.code = sess.code; }
        set(STUDENT_KEY, JSON.stringify(saved));
        set(PLAYER_KEY, st.player_id);
        msg.className = 'wst-msg ok';
        msg.textContent = 'ようこそ、' + st.name + ' さん！';
        try { window.dispatchEvent(new CustomEvent('wise-student-change', { detail: st })); } catch (e) { /* 古いブラウザ */ }
        setTimeout(function () { closePicker(); tick(); }, 1100);
      } else if (r.status === 401 && r.data.error === 'nomatch') {
        drawName(sess, 'なまえか たんじょうびが ちがうみたい。もういちど やってみよう');
      } else if (r.status === 409) {
        drawName(sess, 'おなじ なまえと たんじょうびの ひとが いるよ。せんせいに きいてね');
      } else if (r.status === 429) {
        drawLocked(sess, r.data.error === 'too_many' ? 60 : (r.data.wait_min || 10));
      } else if (r.status === 404 && sess.code) {
        drawCode('コードが ちがうみたい。せんせいに きいてね');
      } else if (r.status === 401) {
        drawName(sess, 'ログインが きれたみたい。ページを ひらきなおしてね');
      } else {
        drawName(sess, 'うまく つながらなかったよ。もういちど やってみてね（S' + r.status + '）');
      }
    }).catch(function () {
      busy = false;
      drawName(sess, 'うまく つながらなかったよ。もういちど やってみてね');
    });
  }

  function drawLocked(sess, min) {
    codeMode = !!sess.code;
    var card = frame();
    card.appendChild(el('h2', 'wst-h', 'すこし おやすみ'));
    card.appendChild(el('p', 'wst-p', 'まちがいが つづいたので、あと ' + min + ' ぷんくらい まってね。わからないときは せんせいに きいてね。'));
    var foot = el('div', 'wst-foot');
    foot.appendChild(button('wst-l', '← なまえを いれなおす', function () { drawName(sess, ''); }));
    foot.appendChild(button('wst-l', 'とじる', function () { closePicker(); tick(); }));
    card.appendChild(foot);
  }
  function openCode(code) {
    var v = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    drawCode('', v);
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
  // 先生・保護者・お申し込みのページでは、生徒の名前えらびを出さない
  var NO_PICKER = /^\/(?:learn\/)?(?:teachers|mypage|prints|tokushoho|parent|admin|auth)(?:\/|$)/;
  function noPicker() { return NO_PICKER.test(window.location.pathname); }

  function tick() {
    if (!document.body) return;
    if (noPicker()) { closePicker(); hideChip(); return; }
    hookPage();
    var sess = readSession();
    var isStudent = !!sess && sess.email === STUDENT_EMAIL;
    var cur = current();
    // 教室コードで入った生徒は、ログインしていなくても そのまま
    if (cur && cur.via === 'code') {
      if (get(PLAYER_KEY) !== cur.player_id) set(PLAYER_KEY, cur.player_id);
      loadHomework(cur);
      showChip('who', cur.name);
      return;
    }
    if (!isStudent) {
      clearHomework();
      // ログアウトしたら、次の人の記録がまざらないように忘れる
      if (cur) forget();
      // 教室コードで入っているとちゅうの画面は、とじない
      if (!(back && codeMode)) closePicker();
      hideChip();
      return;
    }
    if (cur) {
      if (get(PLAYER_KEY) !== cur.player_id) set(PLAYER_KEY, cur.player_id);
      loadHomework(cur);
      showChip('who', cur.name);
      return;
    }
    clearHomework();
    if (back) { hideChip(); return; }
    var fresh = sess.exp > Date.now() + 10000;
    // まだ名前をえらんでいない生徒には、いつも名札を出しておく（押すと名前えらびが開く）
    showChip(fresh || window.location.pathname === '/' ? 'pick' : 'home');
    // 名前の画面が自動で出るのは、ログインのあと1度だけ。サイトを開いただけでは出さない
    var id = fresh ? newLogin(sess) : '';
    if (id && document.visibilityState !== 'hidden' && get(ASKED_KEY) !== id) { set(ASKED_KEY, id); openPicker(sess); }
  }

  window.WiseStudent = { current: current, gameUrl: gameUrl, refresh: tick, openCode: openCode };
  // 先生が配るリンク（?class=コード）で開いたら、コードを入れた状態で始める
  try {
    var qs = new URLSearchParams(window.location.search).get('class');
    if (qs && !noPicker() && !(current() && current().via === 'code' && current().code === qs.toUpperCase())) {
      var startCode = function () { openCode(qs); };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startCode); else startCode();
    }
  } catch (e) { /* 古いブラウザ */ }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick);
  else tick();
  setInterval(tick, 1500);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') { tick(); refreshHomework(); } });
  window.addEventListener('pageshow', function (e) { if (e.persisted) refreshHomework(); });
})();
