// SPDX-License-Identifier: AGPL-3.0-or-later
// A test build of the extension (never a release one): both builds made by
// scripts/build.sh with Il Conto's examples and the tests' own adapters
// bundled, then given the test driver (tests/browser/driver), host access to
// the synthetic *.example sites (never to *.test, the hosts the extension
// may not reach) and to the export tests' Il Conto on 127.0.0.1 (unless
// `loopback` is false: then the export page asks the browser for it, as for
// a person's instance, ADR-1005), a content
// script of its own on the examples' sites (which marks the pages it went
// into, as the existing content scripts would go in), a fixed Firefox
// add-on id, and the faults a test asks for in the background's reads of
// the extension's own files (tests/browser/driver/faults.js).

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
/** The test's content script, one per example site, as content/scripts.json lists the existing ones. */
export const MARKED = ['bank.example', 'broker.example', 'www.store.example'];
const MARKERS = MARKED.map((h) => ({ site: `${h} (tests)`, matches: [`https://${h}/*`], js: ['tests-driver/marker.js'], run_at: 'document_idle' }));

/** Where the test build reads IANA's RDAP bootstrap: the synthetic one the sites serve (tests/browser/network.e2e.mjs). */
export const TEST_BOOTSTRAP = 'https://rdap-bootstrap.example/rdap/dns.json';

export function buildTestExtension({ loopback = true } = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-ext-e2e-'));
  const own = fs.readdirSync(TEST_ADAPTERS).map((d) => path.join(TEST_ADAPTERS, d));
  execFileSync('bash', [path.join(ROOT, 'scripts/build.sh')], {
    env: { ...process.env, OUT: out, ILCONTO_EXTRA_ADAPTERS: [...EXAMPLES, ...own].join(':') },
    stdio: 'ignore',
  });
  for (const target of ['chrome', 'firefox']) {
    const dir = path.join(out, target);
    fs.cpSync(path.join(ROOT, 'tests', 'browser', 'driver'), path.join(dir, 'tests-driver'), { recursive: true });
    // The lookup of who owns a domain asks the synthetic registry, never IANA's (runner/rdap.js).
    const rdap = path.join(dir, 'runner', 'rdap.js');
    const code = fs.readFileSync(rdap, 'utf8');
    if (!code.includes("'https://data.iana.org/rdap/dns.json'")) throw new Error("runner/rdap.js doesn't name IANA's bootstrap");
    fs.writeFileSync(rdap, code.replace("'https://data.iana.org/rdap/dns.json'", JSON.stringify(TEST_BOOTSTRAP)));
    const file = path.join(dir, 'manifest.json');
    const m = JSON.parse(fs.readFileSync(file, 'utf8'));
    m.content_scripts = [...(m.content_scripts || []), DRIVER];
    const scripts = path.join(dir, 'content', 'scripts.json');
    const listed = JSON.parse(fs.readFileSync(scripts, 'utf8'));
    listed.scripts.push(...MARKERS);
    fs.writeFileSync(scripts, JSON.stringify(listed, null, 2));
    if (target === 'chrome') {
      // And the export tests' Il Conto, on this computer.
      m.host_permissions.push('https://*.example/*', ...(loopback ? ['http://127.0.0.1/*'] : []));
      m.background.service_worker = 'tests-driver/sw.js';
    } else {
      m.permissions.push('https://*.example/*', ...(loopback ? ['http://127.0.0.1/*'] : []));
      m.background.scripts = ['tests-driver/faults.js', ...m.background.scripts, 'tests-driver/background.js'];
      m.browser_specific_settings = { gecko: { id: FIREFOX_ID } };
    }
    fs.writeFileSync(file, JSON.stringify(m, null, 2));
  }
  return { chrome: path.join(out, 'chrome'), firefox: path.join(out, 'firefox'), remove: () => fs.rmSync(out, { recursive: true, force: true }) };
}
