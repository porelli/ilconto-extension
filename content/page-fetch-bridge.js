// Runs in the PAGE context (not content script isolated world).
// Receives fetch requests via postMessage, performs them with the page's
// full cookie jar and session context, and posts results back.
// This is the equivalent of how Tampermonkey userscripts call fetch().
(function () {
  'use strict';
  window.addEventListener('message', async function (event) {
    if (!event.data || event.data.type !== 'be-fetch-request') return;

    var callId = event.data.callId;
    var url = event.data.url;
    var opts = event.data.options || {};

    try {
      var resp = await fetch(url, {
        method: opts.method || 'GET',
        credentials: opts.credentials || 'include',
        headers: opts.headers || {},
        body: opts.body || undefined,
      });
      var body = await resp.text();
      window.postMessage({
        type: 'be-fetch-response',
        callId: callId,
        ok: resp.ok,
        status: resp.status,
        body: body,
      }, '*');
    } catch (e) {
      window.postMessage({
        type: 'be-fetch-response',
        callId: callId,
        ok: false,
        status: 0,
        body: '',
        error: e.message,
      }, '*');
    }
  });

  // Signal that the bridge is ready
  window.postMessage({ type: 'be-fetch-bridge-ready' }, '*');
})();
