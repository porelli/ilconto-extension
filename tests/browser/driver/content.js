// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only (never in a release build): on https://driver.example/, relays
// the test's messages to the extension's background and posts the answers back.
(function () {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.toExtension !== true) return;
    const { n, message } = event.data;
    api.runtime.sendMessage(message, (answer) => window.postMessage({ fromExtension: true, n, answer }, window.location.origin));
  });
  // Listening: the browser's start waits for this mark before it sends (a message
  // posted before this script ran is heard by no one, and its answer never comes).
  document.documentElement.dataset.ilcontoDriver = 'listening';
})();
