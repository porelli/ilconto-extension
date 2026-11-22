// Content script (document_start) — Canada Life. Injects canadalife-page.js
// before the site's own scripts run, so it sees the app's first Aura request
// and can join the session (see canadalife-page.js).
'use strict';
(function () {
  const s = document.createElement('script');
  s.src = chrome.runtime.getURL('content/canadalife-page.js');
  s.onload = () => s.remove();
  (document.head || document.documentElement).appendChild(s);
})();
