// SPDX-License-Identifier: AGPL-3.0-or-later
// A test build of the extension (never a release one): both builds made by
// scripts/build.sh with Il Conto's examples and the tests' own adapters
// bundled, then given the test driver (tests/browser/driver), host access to
// the synthetic *.example sites (never to *.test, the hosts the extension
// may not reach) and to the export tests' Il Conto on 127.0.0.1 (unless
// `loopback` is false: then the export page asks the browser for it, as for
// a person's instance, ADR-1005), a mark the watcher leaves in the pages
// it went into (runner/watch.js, ADR-1021: what the extension puts in a
// supported site's page, which a paused site gets none of), a fixed Firefox
// add-on id, and the faults a test asks for in the background's reads of
// the extension's own files (tests/browser/driver/faults.js); with
// `submit`, Submit's target set to it (catalogue/submit.json, ADR-1183),
// as a release would set it once the repository is public.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'ilconto');
export const EXAMPLES = ['example-bank', 'example-broker', 'example-store'].map((e) => path.join(FIXTURES, 'adapters', 'examples', e));
export const TEST_ADAPTERS = path.join(ROOT, 'tests', 'browser', 'adapters');
export const FIREFOX_ID = 'ilconto-extension-tests@ilconto.test';

const DRIVER = { matches: ['https://driver.example/*'], js: ['tests-driver/content.js'], run_at: 'document_idle' };
/** The examples' sites, which the watcher goes into (their adapters are bundled in the test build). */
export const MARKED = ['bank.example', 'broker.example', 'www.store.example'];
/** What the test build's watcher leaves in a page it went into: a mark a test reads from the page. */
const MARK = "\n// Tests only: the page's mark that the watcher went in.\nif (typeof document !== 'undefined') document.documentElement.dataset.ilcontoInjected = '1';\n";

/** Where the test build reads IANA's RDAP bootstrap: the synthetic one the sites serve (tests/browser/network.e2e.mjs). */
export const TEST_BOOTSTRAP = 'https://rdap-bootstrap.example/rdap/dns.json';

/**
 * Bundled adapters as they were before a fix, for a browser test to show what the fix
 * changed (`variants`): `{from, id, manifest}`, the folder adapters/<from>'s code under
 * another id, its manifest as `manifest(m)` makes it, run in a copy of the person's tab
 * (no extension.json), written to `dir`. Answers their folders.
 */
function variantFolders(dir, variants) {
  return variants.map(({ from, id, manifest }) => {
    const folder = path.join(dir, id);
    fs.mkdirSync(folder, { recursive: true });
    const source = path.join(ROOT, 'adapters', from);
    const read = JSON.parse(fs.readFileSync(path.join(source, 'adapter.json'), 'utf8'));
    fs.writeFileSync(path.join(folder, 'adapter.json'), `${JSON.stringify({ ...manifest(read), id, name: `Test: ${read.name}, before its fix` }, null, 2)}\n`);
    fs.copyFileSync(path.join(source, 'adapter.js'), path.join(folder, 'adapter.js'));
    return folder;
  });
}

/**
 * The test build: the examples' adapters and, unless `testAdapters` is false, the tests' own
 * (tests/browser/adapters), which share bank.example with Example Bank, and the `variants`
 * of bundled adapters a suite asks for (variantFolders). The usability harness
 * leaves them out, so the person's sites show what a real build shows.
 */
export function buildTestExtension({ loopback = true, submit, testAdapters = true, variants = [] } = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-ext-e2e-'));
  const own = testAdapters ? fs.readdirSync(TEST_ADAPTERS).map((d) => path.join(TEST_ADAPTERS, d)) : [];
  const made = variantFolders(path.join(out, 'variants'), variants);
  execFileSync('bash', [path.join(ROOT, 'scripts/build.sh')], {
    env: { ...process.env, OUT: out, ILCONTO_EXTRA_ADAPTERS: [...EXAMPLES, ...own, ...made].join(':') },
    stdio: 'ignore',
  });
  for (const target of ['chrome', 'firefox']) {
    const dir = path.join(out, target);
    fs.cpSync(path.join(ROOT, 'tests', 'browser', 'driver'), path.join(dir, 'tests-driver'), { recursive: true });
    if (submit !== undefined) fs.writeFileSync(path.join(dir, 'catalogue', 'submit.json'), `${JSON.stringify(submit, null, 2)}\n`);
    // The lookup of who owns a domain asks the synthetic registry, never IANA's (runner/rdap.js).
    const rdap = path.join(dir, 'runner', 'rdap.js');
    const code = fs.readFileSync(rdap, 'utf8');
    if (!code.includes("'https://data.iana.org/rdap/dns.json'")) throw new Error("runner/rdap.js doesn't name IANA's bootstrap");
    fs.writeFileSync(rdap, code.replace("'https://data.iana.org/rdap/dns.json'", JSON.stringify(TEST_BOOTSTRAP)));
    const file = path.join(dir, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    m.content_scripts = [...(m.content_scripts || []), DRIVER];
    fs.appendFileSync(path.join(dir, 'runner', 'watch.js'), MARK);
    if (target === 'chrome') {
      // And the export tests' Il Conto, on this computer; and GitHub's API, which the tests' proxy
      // answers with a stand-in (a person's browser asks for it at "Sign in to GitHub", ADR-1182).
      m.host_permissions.push('https://*.example/*', 'https://api.github.com/*', ...(loopback ? ['http://127.0.0.1/*'] : []));
      m.background.service_worker = 'tests-driver/sw.js';
    } else {
      m.permissions.push('https://*.example/*', 'https://api.github.com/*', ...(loopback ? ['http://127.0.0.1/*'] : []));
      m.background.scripts = ['tests-driver/faults.js', ...m.background.scripts, 'tests-driver/background.js'];
      m.browser_specific_settings = { gecko: { id: FIREFOX_ID } };
    }
    fs.writeFileSync(file, JSON.stringify(m, null, 2));
  }
  return { chrome: path.join(out, 'chrome'), firefox: path.join(out, 'firefox'), remove: () => fs.rmSync(out, { recursive: true, force: true }) };
}
