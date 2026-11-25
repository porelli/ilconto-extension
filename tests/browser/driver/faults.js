// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only (never in a release build), loaded before the background: the
// browser aborting the background's reads of the extension's own files, as
// a test asks. `ilcontoTestFaults` in local storage names a file (its path
// in the extension) and how many of its next fetches fail with the
// AbortError a browser gives ("The operation was aborted."); kept there, so
// it holds for a background that starts again.
(function () {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const KEY = 'ilcontoTestFaults';
  const own = api.runtime.getURL('');
  const real = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.startsWith(own)) {
      const faults = (await api.storage.local.get(KEY))[KEY] || {};
      const file = href.slice(own.length);
      if (faults[file] > 0) {
        faults[file] -= 1;
        await api.storage.local.set({ [KEY]: faults });
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
    }
    return real(url, init);
  };
})();
