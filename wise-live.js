/**
 * WISE オンラインレッスン部屋 — ゲーム側の共有部品（wise-live.js）
 *
 * ゲームがレッスン部屋（https://wise-englishclub.com/lesson/）の中に開かれたときだけ動く。
 * 部屋のページから「hello」が届いたら、このゲームの画面（見た目のHTML）・押した場所・
 * 入力した文字を、部屋のページへ postMessage で送る。部屋のページが先生の画面へ中継する。
 *
 * - ふつうにゲームを開いたとき（iframe でないとき）は何もしない。
 * - 決まったサイト（ALLOWED）からの hello にしか答えない。送り先もそのサイトに限る。
 * - ゲームの中身・記録・XP には触らない（見て送るだけ）。
 *
 * wise-xp.js を読み込んでいるゲームでは、iframe の中にいるときだけ wise-xp.js がこのファイルを読み込む。
 * wise-xp.js を使っていないゲームは <script src=".../wise-live.js" defer></script> を1行足す。
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.parent === window) return;
  if (window.__wiseLive) return;
  window.__wiseLive = true;

  var ALLOWED = [
    'https://wise-englishclub.com',
    'https://www.wise-englishclub.com',
    'https://learn.wise-englishclub.com'
  ];
  var isAllowed = function (origin) {
    return ALLOWED.indexOf(origin) >= 0 || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  };

  var DOM_INTERVAL = 350;            // 画面を送る間隔（ms）
  var MAX_DOM = 200 * 1024;          // 1回に送る画面の上限
  var MAX_CANVAS_PX = 900 * 900;     // 画像にして送る canvas の大きさの上限

  var parentOrigin = null;
  var domTimer = null, lastKey = '', lastHead = '', observer = null;

  function post(m) {
    if (!parentOrigin) return;
    try { m.source = 'wise-live'; window.parent.postMessage(m, parentOrigin); } catch (e) { /* 何もしない */ }
  }
  function absUrl(u) { try { return new URL(u, document.baseURI).href; } catch (e) { return u; } }
  function attrsOf(el) { var o = {}; for (var i = 0; i < el.attributes.length; i++) o[el.attributes[i].name] = el.attributes[i].value; return o; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function size() { return { w: window.innerWidth, h: window.innerHeight }; }

  // ---- 見た目（スタイル）を送る ----
  function sendHead(force) {
    var parts = [];
    document.querySelectorAll('link[rel~="stylesheet"], style').forEach(function (el) {
      if (el.tagName === 'LINK') parts.push('<link rel="stylesheet" href="' + esc(absUrl(el.getAttribute('href'))) + '">');
      else if (el.textContent.trim()) parts.push('<style>' + el.textContent + '</style>');
    });
    // CSS-in-JS などで中身が空の <style> に足されたルールも拾う
    for (var i = 0; i < document.styleSheets.length; i++) {
      var sh = document.styleSheets[i];
      if (sh.ownerNode && sh.ownerNode.tagName === 'STYLE' && !sh.ownerNode.textContent.trim()) {
        try { parts.push('<style>' + Array.prototype.map.call(sh.cssRules, function (r) { return r.cssText; }).join('\n') + '</style>'); } catch (e) { /* 読めないものは飛ばす */ }
      }
    }
    var html = parts.join('');
    if (!force && html === lastHead) return;
    lastHead = html;
    post({ t: 'head', base: document.baseURI, html: html, htmlAttrs: attrsOf(document.documentElement) });
  }

  // ---- 画面（body）を写して送る ----
  function serialize(withImages) {
    var body = document.body; if (!body) return '';
    var clone = body.cloneNode(true);
    var src = body.querySelectorAll('input, textarea, select');
    var dst = clone.querySelectorAll('input, textarea, select');
    src.forEach(function (el, i) {
      var c = dst[i]; if (!c) return;
      if (el.tagName === 'TEXTAREA') c.textContent = el.value;
      else if (el.tagName === 'SELECT') Array.prototype.forEach.call(c.options, function (o, j) { o.toggleAttribute('selected', !!(el.options[j] && el.options[j].selected)); });
      else if (el.type === 'checkbox' || el.type === 'radio') c.toggleAttribute('checked', el.checked);
      else if (el.type !== 'password') c.setAttribute('value', el.value);
    });
    if (withImages) {
      var sc = body.querySelectorAll('canvas'), dc = clone.querySelectorAll('canvas');
      sc.forEach(function (cv, i) {
        try {
          if (!dc[i] || cv.width * cv.height > MAX_CANVAS_PX || !cv.width) return;
          var img = document.createElement('img');
          img.src = cv.toDataURL('image/jpeg', 0.55);
          img.setAttribute('style', cv.getAttribute('style') || '');
          img.className = cv.className;
          img.style.width = cv.clientWidth + 'px'; img.style.height = cv.clientHeight + 'px';
          dc[i].replaceWith(img);
        } catch (e) { /* 読めない canvas はそのまま */ }
      });
    }
    clone.querySelectorAll('script, noscript, iframe, object, embed').forEach(function (n) { n.remove(); });
    clone.querySelectorAll('[src]').forEach(function (n) { var v = n.getAttribute('src'); if (v && v.indexOf('data:') !== 0) n.setAttribute('src', absUrl(v)); });
    clone.querySelectorAll('[srcset]').forEach(function (n) { n.removeAttribute('srcset'); });
    return clone.innerHTML;
  }
  function sendDom() {
    domTimer = null;
    if (!parentOrigin) return;
    sendHead(false);
    var html;
    try { html = serialize(true); if (html.length > MAX_DOM) html = serialize(false); } catch (e) { return; }
    if (html.length > MAX_DOM) html = '<div style="padding:40px;font-size:20px">画面が大きすぎて映せません</div>';
    var s = size(), sy = (document.scrollingElement || document.documentElement).scrollTop || 0;
    var key = html.length + ':' + s.w + 'x' + s.h + ':' + sy + ':' + html;
    if (key === lastKey) return;
    lastKey = key;
    post({ t: 'dom', html: html, w: s.w, h: s.h, sy: sy, bodyAttrs: attrsOf(document.body) });
  }
  function scheduleDom() { if (!domTimer) domTimer = setTimeout(sendDom, DOM_INTERVAL); }

  function labelOf(el) {
    var b = (el.closest && el.closest('button, [role="button"], a, label, li, [onclick]')) || el;
    var t = (b.innerText || b.value || (b.getAttribute && b.getAttribute('aria-label')) || '').trim().replace(/\s+/g, ' ');
    return t.slice(0, 24);
  }

  function start() {
    if (observer) return;
    observer = new MutationObserver(scheduleDom);
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    document.addEventListener('input', scheduleDom, true);
    window.addEventListener('resize', scheduleDom);
    document.addEventListener('scroll', function () {
      post({ t: 'scroll', sy: (document.scrollingElement || document.documentElement).scrollTop || 0 });
    }, { capture: true, passive: true });
    document.addEventListener('pointerdown', function (e) {
      var s = size();
      post({ t: 'tap', x: +(e.clientX / s.w).toFixed(4), y: +(e.clientY / s.h).toFixed(4), label: labelOf(e.target) });
    }, true);
    var typed = function (el) {
      if (el && el.tagName === 'INPUT' && el.type !== 'checkbox' && el.type !== 'radio' && el.type !== 'password' && el.value) post({ t: 'typed', value: el.value.slice(0, 60) });
    };
    document.addEventListener('change', function (e) { typed(e.target); }, true);
    document.addEventListener('keydown', function (e) { if (e.key === 'Enter') typed(e.target); }, true);
    // canvas のゲームは DOM が変わらなくても絵が動くので、1秒ごとにも送る
    setInterval(function () { if (document.querySelector('canvas')) { lastKey = ''; scheduleDom(); } }, 1000);
  }

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.source !== 'wise-lesson' || e.source !== window.parent || !isAllowed(e.origin)) return;
    if (d.type === 'hello') {
      parentOrigin = e.origin;
      post({ t: 'ready', url: location.href, title: document.title });
      lastKey = ''; lastHead = '';
      start();
      sendHead(true); scheduleDom();
    }
  });
})();
