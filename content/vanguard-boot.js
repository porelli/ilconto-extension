// Content script (document_start) — Vanguard AU. Injects vanguard-page.js
// SPDX-License-Identifier: AGPL-3.0-or-later
// before the app's scripts so it sees the app's first API request and can
// reuse its sign-in (see vanguard-page.js).
'use strict';
(function () {
  const s = document.createElement('script');
  s.src = chrome.runtime.getURL('content/vanguard-page.js');
  s.onload = () => s.remove();
  (document.head || document.documentElement).appendChild(s);
})();
