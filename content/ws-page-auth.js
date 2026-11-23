// Runs in the PAGE context (not content script isolated world).
// SPDX-License-Identifier: AGPL-3.0-or-later
// Reads localStorage for Wealthsimple OAuth tokens and posts result back.
(function () {
  let auth = null;
  for (let i = 0; i < localStorage.length; i++) {
    try {
      const v = JSON.parse(localStorage.getItem(localStorage.key(i)));
      if (v && v.access_token && v.identity_canonical_id) {
        auth = { accessToken: v.access_token, identityId: v.identity_canonical_id };
        break;
      }
    } catch (e) { /* not JSON, skip */ }
  }
  window.postMessage({ type: 'bank-extract-ws-auth', auth }, '*');
})();
