// Runs in the PAGE context on www.ing.com.au (injected by content/ing.js).
// SPDX-License-Identifier: AGPL-3.0-or-later
// ING's JSON API needs every request signed with the RSA key the web app
// generates in memory at login (ing-key-store); only page scripts can reach
// it. This answers 'be-ing-request' messages for /api/ paths: 'signed' calls
// get X-AuthToken + X-MessageSignature headers, 'form' calls get the token as
// a form field. The token itself is never posted back.
(function () {
  'use strict';
  const ready = () => window.postMessage({ type: 'be-ing-page-ready' }, '*');
  // Injected again (the content script retries after a missed ready signal):
  // keep the one listener, just answer the new readiness wait.
  if (window.__beIngPage) return ready();
  window.__beIngPage = true;

  // Only same-origin /api/ URLs, judged after normalisation (dot segments,
  // %2e, backslashes): returns the URL to request, or null.
  const apiUrl = (path) => {
    if (typeof path !== 'string') return null;
    let u;
    try { u = new URL(path, location.origin); } catch (e) { return null; }
    return u.origin === location.origin && u.pathname.startsWith('/api/') ? u.href : null;
  };

  // The app keeps the live token on <ing-globals> (refreshed every few
  // minutes); form fields hold a copy that can lag behind a refresh.
  const token = () => {
    const g = document.querySelector('ing-globals');
    if (g && g.client && g.client.token) return g.client.token;
    const el = document.querySelector('input[name="X-AuthToken"]');
    return el && el.value ? el.value : null;
  };

  window.addEventListener('message', async (event) => {
    if (event.source !== window || !event.data || event.data.type !== 'be-ing-request') return;
    const { callId, kind, path, body, fields } = event.data;
    const reply = (msg) => window.postMessage({ type: 'be-ing-response', callId, ...msg }, '*');
    try {
      const url = apiUrl(path);
      if (!url) return reply({ error: 'bad-path' });
      const t = token();
      const keyStore = document.querySelector('ing-key-store');
      if (!t || (kind === 'signed' && (!keyStore || typeof keyStore.signMessage !== 'function'))) return reply({ error: 'no-session' });
      let resp;
      if (kind === 'signed') {
        const b = body || '';
        resp = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'X-AuthToken': t,
            'X-MessageSignature': keyStore.signMessage('X-AuthToken:' + t + b),
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: b,
        });
      } else if (kind === 'form') {
        const form = new URLSearchParams({ 'X-AuthToken': t });
        for (const [k, v] of Object.entries(fields || {})) form.append(k, v == null ? '' : String(v));
        resp = await fetch(url, { method: 'POST', credentials: 'include', body: form });
      } else {
        return reply({ error: 'bad-kind' });
      }
      reply({ status: resp.status, body: await resp.text() });
    } catch (e) {
      reply({ error: 'network', message: String(e && e.message) });
    }
  });

  ready();
})();
