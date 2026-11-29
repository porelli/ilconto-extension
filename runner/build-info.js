// Il Conto extension: the build line at the bottom of the popup, the side
// panel and an adapter's Details page (ADR-1002, decision 16; the user's
// request of 2026-11-25).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Build <version>.<build> · <commit> · <date>", from the build-info.json
// scripts/build.sh writes into each build (scripts/build-info.mjs), so the
// person sees which code the browser runs: a "-dirty" commit is a build of
// uncommitted changes. Read from the extension's own files only.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, () => {
  'use strict';

  /** The build's file, beside its manifest (scripts/build-info.mjs's FILE). */
  const FILE = 'build-info.json';
  /** What the line says when the build has no stamp it can read. */
  const MISSING = 'Build unknown: build the extension with scripts/build.sh and load dist/chrome or dist/firefox.';

  const isText = (v) => typeof v === 'string' && v !== '';

  /** The line for a stamp, or MISSING when it isn't one. */
  function line(info) {
    if (info === null || typeof info !== 'object' || ![info.version, info.commit, info.date].every(isText) || !Number.isSafeInteger(info.build)) return MISSING;
    return `Build ${info.version}.${info.build} · ${info.commit} · ${info.date}`;
  }

  /** The build's stamp, read with `fetchFile` from the extension's files through `api`; null if it can't be. */
  async function read(api, fetchFile) {
    try {
      const response = await fetchFile(api.runtime.getURL(FILE));
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  /** Shows the build's line in `doc`'s #be-build; answers it. */
  async function show(doc, api, fetchFile) {
    const text = line(await read(api, fetchFile));
    doc.getElementById('be-build').textContent = text;
    return text;
  }

  function start(root) {
    root.IlContoBuildInfo = { ready: show(root.document, root.browser || root.chrome, root.fetch.bind(root)) };
    return root.IlContoBuildInfo;
  }

  return { FILE, MISSING, line, read, show, start };
});
