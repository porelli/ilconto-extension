// Runs in the PAGE context on my.canadalife.com (injected by
// SPDX-License-Identifier: AGPL-3.0-or-later
// content/canadalife.js). The site is a Salesforce community: its data comes
// from Aura Apex actions, which need the app's own `aura.context` and
// `aura.token`. Those can't be read from the framework ($A.getToken is
// locked), so this script remembers them from the app's own XMLHttpRequest
// bodies and uses them for the extension's calls. They are never posted back.
(function () {
  'use strict';
  if (window.__beClPage) { window.postMessage({ type: 'be-cl-page-ready' }, '*'); return; }
  window.__beClPage = true;

  let auraContext = null;
  let auraToken = null;
  const remember = (body) => {
    try {
      const text = typeof body === 'string' ? body : (body instanceof URLSearchParams ? body.toString() : null);
      if (!text || text.indexOf('aura.context=') === -1) return;
      const p = new URLSearchParams(text);
      if (p.get('aura.context')) auraContext = p.get('aura.context');
      if (p.get('aura.token')) auraToken = p.get('aura.token');
    } catch (e) { /* not ours */ }
  };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) { remember(body); return send.apply(this, arguments); };
  const pageFetch = window.fetch;
  window.fetch = function (input, init) { if (init && init.body) remember(init.body); return pageFetch.apply(this, arguments); };

  // Only the read-only controllers the extension needs.
  const ALLOWED = /^(MclawGrsaActivityPlansController|MclawCompliantEStatementsController)$/;
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  let seq = 0;

  window.addEventListener('message', async (event) => {
    if (event.source !== window || !event.data || event.data.type !== 'be-cl-request') return;
    const { callId, classname, method, params } = event.data;
    const reply = (msg) => window.postMessage({ type: 'be-cl-response', callId, ...msg }, '*');
    try {
      if (!ALLOWED.test(String(classname)) || !/^[A-Za-z]+$/.test(String(method))) return reply({ error: 'not-allowed' });
      // The app sends a request every few seconds; wait up to 15 s for one.
      for (let i = 0; i < 30 && !(auraContext && auraToken); i++) await wait(500);
      if (!auraContext || !auraToken) return reply({ error: 'no-context' });
      seq++;
      const message = { actions: [{ id: `${900 + seq};a`, descriptor: 'aura://ApexActionController/ACTION$execute', callingDescriptor: 'UNKNOWN',
        params: { namespace: '', classname, method, params: params || {}, cacheable: false, isContinuation: false } }] };
      const body = new URLSearchParams({ message: JSON.stringify(message), 'aura.context': auraContext, 'aura.pageURI': location.pathname, 'aura.token': auraToken });
      const resp = await pageFetch.call(window, `/s/sfsites/aura?r=${900 + seq}&aura.ApexAction.execute=1`, { method: 'POST', body, credentials: 'include' });
      const text = await resp.text();
      let json = null;
      try { json = JSON.parse(text.replace(/^\s*while\(1\);\s*/, '').replace(/^\/\*[\s\S]*?\*\/\s*/, '')); } catch (e) { /* login page */ }
      if (!json) return reply({ error: 'session', status: resp.status });
      if ((json.events || []).some(e => /invalidSession|clientOutOfSync/i.test(JSON.stringify(e.descriptor || e)))) return reply({ error: 'session', status: resp.status });
      const a = json.actions && json.actions[0];
      if (!a || a.state !== 'SUCCESS') return reply({ error: 'action', state: a && a.state });
      const rv = a.returnValue;
      reply({ returnValue: rv && Object.prototype.hasOwnProperty.call(rv, 'returnValue') ? rv.returnValue : rv });
    } catch (e) {
      reply({ error: 'network' });
    }
  });

  window.postMessage({ type: 'be-cl-page-ready' }, '*');
})();
