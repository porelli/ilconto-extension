// Test helper: Il Conto's shared source pages (vendor/ilconto/source-pages.js,
// ADR-1041) as the extension's pages have them, a global of this realm, and
// their pinned fixtures (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { load, ROOT } from './runner.mjs';

const BUNDLE = path.join(ROOT, 'vendor', 'ilconto', 'source-pages.js');
if (globalThis.IlContoSourcePages === undefined) {
  vm.runInThisContext(fs.readFileSync(BUNDLE, 'utf8'), { filename: BUNDLE });
}

/** The shared pages' module, as `IlContoSourcePages`. */
export const pages = globalThis.IlContoSourcePages;

/** Their DOM renderer (runner/source-pages-ui.js), as the pages have it: `IlContoSourcePagesUi`. */
export const pagesUi = load('runner/source-pages-ui.js');
globalThis.IlContoSourcePagesUi = pagesUi;

/** One of the shared pages' pinned fixtures (adapters/source-pages/fixtures). */
export const fixture = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'ilconto', 'adapters', 'source-pages', 'fixtures', name), 'utf8'));
