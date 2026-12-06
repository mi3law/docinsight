// DocInsight content script, on Google Docs document pages and Google Slides presentation pages only. It adds one
// button near the editor's toolbar; the button opens DocInsight's own page as a full-size overlay in an iframe (the
// extension's page, with its own CSP and DOM). That page asks this script, by postMessage, for two things only: the
// page's request parameters, and fetches of this file's own history and text export, which this script makes
// same-origin with the teacher's own Google session. Any other address is refused. Nothing is stored and nothing goes
// anywhere but docs.google.com.
(function () {
  'use strict';
  if (window.top !== window || window.__docinsightContent) return;
  window.__docinsightContent = true;

  var m = location.pathname.match(/^\/(document|presentation)\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{25,100})(?:\/|$)/);
  if (!m) return;
  var kind = m[1], docId = m[2];
  var app = kind === 'presentation' ? 'slides' : 'docs';
  var extOrigin = new URL(chrome.runtime.getURL('')).origin;
  var overlay = null, frame = null, button = null;
  var REOPEN = 'docinsight:reopen';

  // --- Allowed requests: this file's revisions/tiles, revisions/load and plain-text export, nothing else. ---
  function allowed(url) {
    var u;
    try { u = new URL(url); } catch (e) { return false; }
    if (u.origin !== 'https://docs.google.com') return false;
    var base = '/' + kind + '/d/' + docId + '/';
    if (u.pathname === base + 'revisions/tiles' || u.pathname === base + 'revisions/load') return true;
    if (app === 'slides') return u.pathname === base + 'export/txt';
    var txt = u.searchParams.get('format') === 'txt';
    if (txt && (u.pathname === base + 'export' || /^\/document\/u\/\d+\/d\/[A-Za-z0-9_-]+\/export$/.test(u.pathname) && u.pathname.indexOf('/d/' + docId + '/') > 0)) return true;
    if (txt && u.pathname === '/document/export' && u.searchParams.get('id') === docId) return true;
    return false;
  }

  function pageParams() {
    return new Promise(function (resolve) {
      var done = false;
      function on(ev) {
        if (done) return;
        done = true;
        document.removeEventListener('docinsight:params', on);
        var p = {};
        try { p = JSON.parse(ev.detail || '{}'); } catch (e) { p = {}; }
        resolve(p);
      }
      document.addEventListener('docinsight:params', on);
      document.dispatchEvent(new CustomEvent('docinsight:get-params'));
      setTimeout(function () { if (!done) { done = true; document.removeEventListener('docinsight:params', on); resolve({ timeout: true }); } }, 3000);
    });
  }

  // The page title without the editor's name after the last dash ("Essay - Google Docs", in any language).
  function title() {
    var t = document.title || '';
    return t.replace(/\s+[-–—]\s+[^-–—]*Google[^-–—]*$/, '').trim();
  }

  function reply(msg) {
    if (frame && frame.contentWindow) frame.contentWindow.postMessage(msg, extOrigin);
  }

  window.addEventListener('message', function (ev) {
    if (!frame || ev.source !== frame.contentWindow || ev.origin !== extOrigin) return;
    var msg = ev.data;
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    if (msg.type === 'docinsight:hello') {
      pageParams().then(function (p) {
        reply({
          type: 'docinsight:context', id: msg.id, docId: docId, app: app, title: title(), href: location.origin + location.pathname,
          office: /[?&]rtpof=true/.test(location.search), params: p,
        });
      });
    } else if (msg.type === 'docinsight:fetch') {
      if (!allowed(msg.url)) { reply({ type: 'docinsight:fetched', id: msg.id, error: 'refused' }); return; }
      fetch(msg.url, { credentials: 'include', headers: msg.plain ? {} : { 'x-same-domain': '1' }, cache: 'no-store' })
        .then(function (r) { return r.text().then(function (text) { reply({ type: 'docinsight:fetched', id: msg.id, status: r.status, text: text }); }); })
        .catch(function (e) { reply({ type: 'docinsight:fetched', id: msg.id, error: String(e && e.message || e) }); });
    } else if (msg.type === 'docinsight:close') {
      close();
    } else if (msg.type === 'docinsight:reload-page') {
      // DocInsight is about to reload itself after an update; reload the Doc after it, to load the new version here,
      // and open DocInsight again once the Doc is back.
      try { sessionStorage.setItem(REOPEN, String(Date.now())); } catch (e) { /* storage blocked: the teacher reopens it */ }
      setTimeout(function () { location.reload(); }, 600);
    }
  });

  function open(page) {
    if (overlay) { overlay.hidden = false; frame.focus(); return; }
    overlay = document.createElement('div');
    overlay.setAttribute('data-docinsight', 'overlay');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:rgba(20,24,40,.45);display:flex;padding:12px;box-sizing:border-box;';
    frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('extension/' + (page || 'overlay') + '.html') + '#doc=' + encodeURIComponent(docId);
    frame.title = 'DocInsight';
    frame.allow = 'clipboard-write';
    frame.style.cssText = 'flex:1;border:0;border-radius:10px;background:#fff;box-shadow:0 10px 40px rgba(0,0,0,.35);';
    overlay.appendChild(frame);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.documentElement.appendChild(overlay);
    frame.focus();
  }

  function close() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    frame = null;
    if (button) button.focus();
  }

  document.addEventListener('keydown', function (e) {
    if (overlay && e.key === 'Escape') { e.preventDefault(); close(); }
  }, true);

  // After an update reloaded the Doc (within the last minute), open DocInsight again on the new version.
  function reopenAfterUpdate() {
    var at = 0;
    try { at = Number(sessionStorage.getItem(REOPEN)) || 0; sessionStorage.removeItem(REOPEN); } catch (e) { return; }
    if (at && Date.now() - at >= 0 && Date.now() - at < 60000) open('overlay');
  }

  // --- The button: in Docs' title bar when we can find it, else floating in the corner. ---
  function makeButton() {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'DocInsight';
    b.title = 'See how this ' + (app === 'slides' ? 'presentation' : 'document') + ' was written (DocInsight)';
    b.setAttribute('data-docinsight', 'button');
    b.style.cssText = 'font:500 14px/1 "Google Sans",Roboto,Arial,sans-serif;color:#fff;background:#3b4fa0;border:0;border-radius:18px;padding:10px 16px;margin:0 8px;cursor:pointer;';
    b.addEventListener('click', function () { open('overlay'); });
    return b;
  }

  function place() {
    if (button && document.contains(button)) return true;
    button = button || makeButton();
    var host = document.querySelector('.docs-titlebar-buttons') || document.querySelector('#docs-titlebar-share-client-button');
    if (host) {
      if (host.id === 'docs-titlebar-share-client-button') host.parentNode.insertBefore(button, host);
      else host.insertBefore(button, host.firstChild);
      button.style.position = '';
      return true;
    }
    return false;
  }

  if (place()) {
    reopenAfterUpdate();
  } else {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (place() || tries > 20) {
        clearInterval(timer);
        if (!document.contains(button)) {
          button.style.position = 'fixed';
          button.style.left = '16px';
          button.style.bottom = '16px';
          button.style.zIndex = '2147482000';
          document.documentElement.appendChild(button);
        }
        reopenAfterUpdate();
      }
    }, 500);
  }
})();
