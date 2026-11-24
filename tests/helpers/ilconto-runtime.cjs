// Test helper: Il Conto's pinned runtime (vendor/ilconto), loaded once into a
// context of its own, as the extension's background loads it.
// SPDX-License-Identifier: AGPL-3.0-or-later
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..', '..', 'vendor', 'ilconto');
const context = vm.createContext({ URL, URLSearchParams, TextEncoder, TextDecoder, console });
for (const file of ['adapter-runtime.js', 'recipe-adapter.js']) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
module.exports = context.IlContoAdapterRuntime;
module.exports.recipes = context.IlContoRecipeAdapter;
