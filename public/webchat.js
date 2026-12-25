/* 网页聊天：<script src="https://…/webchat.js" data-bot="编号" async></script> */
(function () {
  'use strict';
  var script = document.currentScript;
  var bot = script && script.getAttribute('data-bot');
  if (!bot || window.WebChat) return;
  var site = new URL(script.src).origin;
  var base = '/chat/' + encodeURIComponent(bot);
  var usedKey = 'webchat:' + bot + ':used';
  // 图形和 src/components/webchat/icons.tsx 里的一样
  var ICONS = {
    chat: 'M12 3.5c-5 0-9 3.300-9 7.500 0 2.300 1.200 4.300 3.100 5.700-.1 1.100-.5 2.200-1.300 3.100 1.700-.1 3.200-.7 4.400-1.600.9.2 1.800.3 2.800.3 5 0 9-3.300 9-7.500s-4-7.500-9-7.500z',
    headset: 'M12 3a8 8 0 0 0-8 8v5a3 3 0 0 0 3 3h1.500v-7H6v-1a6 6 0 0 1 12 0v1h-2.500v7H18v.3c0 .7-.6 1.200-1.200 1.200H13v2h3.800a3.200 3.200 0 0 0 3.200-3.200V11a8 8 0 0 0-8-8z',
    question: 'M12 2.500a9.500 9.500 0 1 0 0 19 9.500 9.500 0 0 0 0-19zm0 15.700a1.200 1.200 0 1 1 0-2.400 1.200 1.200 0 0 1 0 2.400zm1.900-6.300c-.7.6-.9.900-.9 1.700v.4h-2v-.5c0-1.500.6-2.300 1.500-3 .7-.6 1.100-.9 1.100-1.600 0-.8-.6-1.400-1.600-1.400s-1.700.6-1.800 1.600h-2c.1-2 1.600-3.400 3.900-3.400 2.200 0 3.600 1.300 3.600 3.100 0 1.500-.9 2.300-1.800 3.100z',
    close: 'M6.400 5 5 6.400 10.600 12 5 17.600 6.400 19 12 13.400 17.600 19 19 17.600 13.400 12 19 6.400 17.600 5 12 10.600z',
  };
  var RADIUS = { round: [20, 999], soft: [14, 16], square: [4, 6] };
  var SIZE = { small: [340, 520], medium: [380, 620], large: [440, 720] };
  var zh = /^zh/i.test(navigator.language || '');
  var state = { open: false, ready: false };
  var ui;

  function el(tag, attrs, parent) {
    var node = document.createElement(tag);
    for (var key in attrs) node.setAttribute(key, attrs[key]);
    if (parent) parent.appendChild(node);
    return node;
  }
  function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[name]);
    svg.appendChild(path);
    return svg;
  }
  function remember(value) {
    try {
      if (value) localStorage.setItem(usedKey, value);
      return localStorage.getItem(usedKey);
    } catch (e) {
      return null;
    }
  }

  function build(look) {
    var side = look.position === 'left' ? 'left' : 'right';
    var radius = RADIUS[look.corners] || RADIUS.soft;
    var size = SIZE[look.size] || SIZE.medium;
    var host = el('div', { 'data-webchat': bot }, document.body);
    // 和网站自己的样式互不影响
    var root = host.attachShadow({ mode: 'open' });
    el('style', {}, root).textContent =
      ':host{all:initial;position:fixed;z-index:2147483000;' + side + ':0;bottom:0;font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}' +
      '*{box-sizing:border-box}[hidden]{display:none!important}' +
      '.b{position:fixed;' + side + ':' + look.offsetX + 'px;bottom:calc(' + look.offsetY + 'px + env(safe-area-inset-bottom));display:flex;align-items:center;gap:8px;min-width:56px;height:56px;padding:0 16px;border:0;border-radius:' + radius[1] + 'px;background:' + look.color + ';color:' + look.ink + ';font-family:inherit;font-size:15px;font-weight:600;line-height:1;cursor:pointer;box-shadow:0 6px 20px rgb(15 23 42/.22);transition:transform .15s}' +
      '.b:hover{transform:translateY(-1px)}.b:focus-visible,.t button:focus-visible{outline:3px solid ' + look.color + ';outline-offset:3px}' +
      'svg{width:24px;height:24px;fill:currentColor;flex-shrink:0}' +
      '.n{position:absolute;top:-4px;' + side + ':-4px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#c81e3c;color:#fff;font:600 12px/20px system-ui;text-align:center}' +
      '.t{position:fixed;' + side + ':' + look.offsetX + 'px;bottom:calc(' + (look.offsetY + 68) + 'px + env(safe-area-inset-bottom));display:flex;align-items:flex-start;max-width:min(280px,calc(100vw - 40px));border:1px solid #dfe5e9;border-radius:' + radius[0] + 'px;background:#fff;color:#16202a;box-shadow:0 6px 20px rgb(15 23 42/.14)}' +
      '.t button{border:0;background:none;color:inherit;font:400 14px/1.5 system-ui;cursor:pointer;text-align:left;padding:10px 4px 10px 14px;overflow-wrap:anywhere}.t button+button{padding:12px;color:#5a6773}.t svg{width:14px;height:14px;display:block}' +
      '.p{position:fixed;' + side + ':' + look.offsetX + 'px;bottom:' + (look.offsetY + 72) + 'px;width:min(' + size[0] + 'px,calc(100vw - ' + look.offsetX * 2 + 'px));height:min(' + size[1] + 'px,calc(100dvh - ' + (look.offsetY + 92) + 'px));overflow:hidden;border-radius:' + radius[0] + 'px;background:#fff;box-shadow:0 16px 48px rgb(15 23 42/.24)}' +
      'iframe{display:block;width:100%;height:100%;border:0;color-scheme:normal}' +
      // 手机上占满屏幕；窗口右上角能关，下面的按钮就收起来
      '@media (max-width:640px),(max-height:480px){.p{inset:0;width:100%;height:100%;border-radius:0}.p:not([hidden])~.b{display:none}}' +
      '@media (prefers-reduced-motion:reduce){.b{transition:none}}';
    var panel = el('div', { class: 'p', role: 'dialog', 'aria-label': look.title, hidden: '' }, root);
    var teaser = el('div', { class: 't', hidden: '' }, root);
    var button = el('button', { type: 'button', class: 'b', 'aria-expanded': 'false', 'aria-label': look.launcherText || look.title }, root);
    var badge = el('span', { class: 'n', hidden: '' });
    ui = { panel: panel, teaser: teaser, button: button, badge: badge, look: look, frame: null };
    paint();
    button.addEventListener('click', toggle);
    if (look.teaser && !remember()) {
      var say = el('button', { type: 'button' }, teaser);
      say.textContent = look.teaser;
      say.addEventListener('click', open);
      var no = el('button', { type: 'button', 'aria-label': zh ? '关闭' : 'Close' }, teaser);
      no.appendChild(icon('close'));
      no.addEventListener('click', function () {
        teaser.hidden = true;
        remember('no');
      });
      setTimeout(function () {
        if (!state.open && remember() !== 'no') teaser.hidden = false;
      }, 1500);
    }
    // 以前聊过的，先在后面打开，有新回复时按钮上会显示
    if (remember() === 'chat') load();
    if (state.wanted) open();
  }
  function paint() {
    var look = ui.look;
    ui.button.replaceChildren(icon(state.open ? 'close' : look.icon));
    if (look.launcherText && !state.open) ui.button.appendChild(document.createTextNode(look.launcherText));
    ui.button.appendChild(ui.badge);
    ui.button.setAttribute('aria-expanded', String(state.open));
  }
  function load() {
    if (ui.frame) return;
    ui.frame = el('iframe', { src: site + base + '?embed=1', title: ui.look.title, allow: 'clipboard-write' }, ui.panel);
  }
  function tell(type) {
    if (state.ready) ui.frame.contentWindow.postMessage({ type: 'webchat:' + type }, site);
  }
  function open() {
    if (!ui) {
      state.wanted = true;
      return;
    }
    if (state.open) return;
    load();
    state.open = true;
    remember('chat');
    ui.teaser.hidden = true;
    ui.panel.hidden = false;
    paint();
    tell('open');
  }
  function close() {
    state.wanted = false;
    if (!ui || !state.open) return;
    state.open = false;
    ui.panel.hidden = true;
    paint();
    tell('close');
    ui.button.focus();
  }
  function toggle() {
    if (state.open) close();
    else open();
  }

  window.addEventListener('message', function (e) {
    if (!ui || !ui.frame || e.source !== ui.frame.contentWindow || e.origin !== site || !e.data) return;
    if (e.data.type === 'webchat:ready') {
      state.ready = true;
      tell(state.open ? 'open' : 'close');
    } else if (e.data.type === 'webchat:hide') close();
    else if (e.data.type === 'webchat:unread') {
      var count = Number(e.data.count) || 0;
      ui.badge.hidden = !count;
      ui.badge.textContent = count > 99 ? '99+' : String(count);
    }
  });
  function isOurs(link) {
    return (link.origin === site && link.pathname === base) || (link.hostname === ui.look.domain && link.pathname === '/');
  }
  // 网页上指向客服页的链接，点了就在这个页面里打开窗口
  document.addEventListener('click', function (e) {
    if (!ui || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var link = e.target.closest && e.target.closest('a[href]');
    if (!link || !isOurs(link)) return;
    e.preventDefault();
    open();
  });
  window.WebChat = { open: open, close: close, toggle: toggle };

  fetch(site + '/api/webchat/' + encodeURIComponent(bot) + '/config')
    .then(function (res) {
      return res.ok ? res.json() : null;
    })
    .then(function (look) {
      if (!look) return console.warn('[webchat] 没有找到这个客服窗口，或者已经停用');
      if (document.body) build(look);
      else
        document.addEventListener('DOMContentLoaded', function () {
          build(look);
        });
    })
    .catch(function () {});
})();
