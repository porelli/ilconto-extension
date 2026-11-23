// Il Conto extension: the page-context fetch bridge.
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Runs in the PAGE context (not the content script's isolated world), injected
// by BankExtract._ensureBridge (content/common.js). It performs the content
// script's fetches with the page's own cookies and session, and posts the
// results back.
//
// It answers only:
//   - messages from this window (event.source) and this page's origin, so no
//     other frame or window can make it fetch;
//   - https URLs on the hosts the page's adapter declares, passed by the
//     content script in the script element's data-hosts attribute;
// it never follows a redirect (one could lead to an undeclared host), and it
// replies only to this page's own origin, never to '*'.
(function () {
  'use strict';
  var script = document.currentScript;
  var declared = ((script && script.getAttribute('data-hosts')) || '').split(' ').filter(Boolean);
  var origin = window.location.origin;

  function reply(message) {
    window.postMessage(message, origin);
  }

  function refuse(callId, reason) {
    reply({ type: 'be-fetch-response', callId: callId, ok: false, status: 0, body: '', error: reason });
  }

  // Why a URL may not be fetched, or '' when it may.
  function refusal(raw) {
    var url;
    try { url = new URL(raw, origin); } catch (e) { return 'Refused: not a URL'; }
    if (url.protocol !== 'https:') return 'Refused: only https URLs';
    if (url.port !== '' || url.username !== '' || url.password !== '') return 'Refused: ' + url.host + ' is not a declared host';
    if (declared.indexOf(url.hostname) === -1) return 'Refused: ' + url.hostname + ' is not a declared host';
    return '';
  }

  window.addEventListener('message', async function (event) {
    if (event.source !== window || event.origin !== origin) return;
    if (!event.data || event.data.type !== 'be-fetch-request') return;

    var callId = event.data.callId;
    var opts = event.data.options || {};
    var why = refusal(event.data.url);
    if (why) { refuse(callId, why); return; }

    try {
      var resp = await fetch(new URL(event.data.url, origin).href, {
        method: opts.method || 'GET',
        credentials: opts.credentials || 'include',
        headers: opts.headers || {},
        body: opts.body || undefined,
        redirect: 'manual',
      });
      if (resp.type === 'opaqueredirect') {
        refuse(callId, 'Refused: ' + new URL(event.data.url, origin).host + ' answered with a redirect, which is not followed');
        return;
      }
      var body = await resp.text();
      reply({ type: 'be-fetch-response', callId: callId, ok: resp.ok, status: resp.status, body: body });
    } catch (e) {
      refuse(callId, e.message);
    }
  });

  // Signal that the bridge is ready
  reply({ type: 'be-fetch-bridge-ready' });
})();
