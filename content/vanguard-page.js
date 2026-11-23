// Runs in the PAGE context on www.vanguard.com.au (injected by
// SPDX-License-Identifier: AGPL-3.0-or-later
// content/vanguard-boot.js). Vanguard Online keeps its Okta access token in
// memory only, so this script remembers the Authorization and x-xsrf-token
// headers of the app's own requests and makes the extension's read-only GETs
// with them. The token is never posted back.
(function () {
  'use strict';
  if (window.__beVgPage) { window.postMessage({ type: 'be-vg-page-ready' }, '*'); return; }
  window.__beVgPage = true;

  let auth = null, xsrf = null;
  const note = (k, v) => {
    const l = String(k).toLowerCase();
    if (l === 'authorization' && /^Bearer\s/.test(v)) auth = v;
    else if (l === 'x-xsrf-token' && v) xsrf = v;
  };
  const setHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.setRequestHeader = function (k, v) { try { note(k, v); } catch (e) { /* ignore */ } return setHeader.apply(this, arguments); };
  const pageFetch = window.fetch;
  window.fetch = function (input, init) {
    try {
      const h = new Headers((init && init.headers) || (input && input.headers) || {});
      h.forEach((v, k) => note(k, v));
    } catch (e) { /* ignore */ }
    return pageFetch.apply(this, arguments);
  };

  // Only the read-only endpoints the extension needs.
  const ALLOWED = [
    /^\/personal\/vanguardonline\/api\/accounts(\/\d+\/(portfolio|cashBalance))?$/,
    /^\/invest\/product\/api\/account-transactions\/\d+\/(cash|order)-transactions$/,
  ];
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const cookieXsrf = () => { const m = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/); return m ? decodeURIComponent(m[1]) : null; };

  window.addEventListener('message', async (event) => {
    if (event.source !== window || !event.data || event.data.type !== 'be-vg-request') return;
    const { callId, path } = event.data;
    const reply = (msg) => window.postMessage({ type: 'be-vg-response', callId, ...msg }, '*');
    try {
      const url = new URL(String(path), location.origin);
      if (url.origin !== location.origin || !ALLOWED.some(re => re.test(url.pathname))) return reply({ error: 'not-allowed' });
      for (let i = 0; i < 30 && !auth; i++) await wait(500);
      if (!auth) return reply({ error: 'no-token' });
      const headers = { Authorization: auth, Accept: 'application/json' };
      if (url.pathname.startsWith('/personal/')) headers['x-xsrf-token'] = xsrf || cookieXsrf() || '';
      else headers['x-correlation-id'] = crypto.randomUUID();
      const resp = await pageFetch.call(window, url.pathname + url.search, { headers, credentials: 'include' });
      reply({ status: resp.status, body: await resp.text() });
    } catch (e) {
      reply({ error: 'network' });
    }
  });

  window.postMessage({ type: 'be-vg-page-ready' }, '*');
})();
