// SPDX-License-Identifier: AGPL-3.0-or-later
// What the browser tests share: one test build, the synthetic sites, one
// browser per suite, and a run of an adapter on a tab of it, as the panel
// asks the background for one.

import fs from 'node:fs';
import path from 'node:path';

import { launch } from './browsers.mjs';
import { buildTestExtension, FIXTURES } from './extension.mjs';
import { Site, startSites } from './sites.mjs';

export { BROWSERS } from './browsers.mjs';
export { FIXTURES };

const DRIVER_PAGE = { status: 200, type: 'text/html', body: Buffer.from('<!doctype html><title>Test driver</title>') };

/**
 * Starts the sites and `name`'s browser with a test build (`loopback`, as
 * buildTestExtension takes it, and its `submit` and `variants`; Firefox's `prefs`;
 * Chromium's `locale` and its command line's own `args`). Answers the
 * suite's world.
 */
export async function suite(name, { loopback, submit, prefs, locale, args, testAdapters, variants } = {}) {
  const built = buildTestExtension({ loopback, submit, testAdapters, variants });
  const sites = await startSites();
  sites.state.pages.set('https://driver.example/', DRIVER_PAGE);
  const browser = await launch(name, { extension: name === 'chromium' ? built.chrome : built.firefox, proxyPort: sites.proxyPort, prefs, locale, args });
  return {
    built,
    sites,
    browser,
    async close() {
      await browser.close();
      await sites.close();
      built.remove();
    },
  };
}

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/**
 * Runs `adapter` on a fresh tab at `url` of `site` (its storage set as the
 * harness sets it): answers the report, or throws the driver's error.
 */
export async function runOn(world, { site, url, setup = {}, adapter, since, clock, known }) {
  const { browser, sites } = world;
  sites.state.site = site;
  const tab = await browser.open(url);
  try {
    const { local, session, cookies = {} } = site.storage(setup);
    await browser.evaluate(tab, `(() => {
      for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v);
      for (const [k, v] of Object.entries(${JSON.stringify(session)})) sessionStorage.setItem(k, v);
      for (const [k, v] of Object.entries(${JSON.stringify(cookies)})) document.cookie = \`\${k}=\${v}; path=/; secure\`;
      return true;
    })()`);
    const found = await browser.send({ ilcontoTest: 'tab', prefix: url });
    if (!found.ok || found.value === null) throw new Error(`no tab at ${url}`);
    const ran = await browser.send({ ilcontoTest: 'run', tabId: found.value, adapter, since, clock, known });
    if (!ran.ok) throw new Error(ran.error);
    // Where the person's own tab is once the run ended (the run works in a copy of it).
    const personUrl = await browser.evaluate(tab, 'location.href');
    return { ...ran.value, tab, tabId: found.value, personUrl };
  } finally {
    await browser.closeTab(tab);
  }
}

/** What the harness's expected.json holds of a report. */
export function expectedOf(report) {
  return JSON.parse(JSON.stringify({
    result: report.result,
    outputs: report.outputs,
    files: report.files.map(({ id, name, media_type, size, sha256 }) => ({ id, name, media_type, size, sha256 })),
  }));
}

/** An Il Conto example adapter's folder, setup and expectation. */
export function example(name) {
  const dir = path.join(FIXTURES, 'adapters', 'examples', name);
  const setup = readJson(path.join(dir, 'harness.json'));
  return {
    dir,
    manifest: readJson(path.join(dir, 'adapter.json')),
    setup,
    site: new Site(path.resolve(dir, setup.pages)),
    expected: readJson(path.join(dir, 'expected.json')),
  };
}

/** Il Conto's recipe conformance list (crates/site-recipe-check/tests/conformance). */
export const CASES = path.join(FIXTURES, 'crates', 'site-recipe-check', 'tests', 'conformance');

export function folders() {
  return readJson(path.join(CASES, 'cases.json')).folders;
}

/** A folder's recipe as a catalogue entry, as Il Conto's conformance test makes it. */
export function entry(folder) {
  const recipe = fs.readFileSync(path.join(FIXTURES, folder.recipe), 'utf8');
  const bankFile = path.join(path.dirname(path.join(FIXTURES, folder.recipe)), 'bank.json');
  const bank = fs.existsSync(bankFile) ? readJson(bankFile) : { name: 'Example Bank', version: '1.0.0', licence: 'CC0-1.0' };
  return { domain: folder.domain, bank, recipe, maintainer: { name: 'Il Conto contributors' } };
}

/** What the Rust runner sent for a read, split as the outputs are (Il Conto's rustRecords). */
export function rustRecords(want) {
  const sent = want.records;
  return {
    transactions: sent.records.filter((r) => r.investment === undefined),
    investments: sent.records.filter((r) => r.investment !== undefined),
    balances: sent.balances,
  };
}

export { Site };

/**
 * How long a check waits for a page to get somewhere: Il Conto's own bound
 * for a real browser (`ILCONTO_TEST_STARTUP_SECS`, default 120 s), so a
 * loaded host only makes a run slower, never a check fail. A count of tries
 * (10 to 30 s) failed a joint check on a busy build host (2026-12-17).
 */
export const BOUND_MS = 1000 * (Number(process.env.ILCONTO_TEST_STARTUP_SECS) || 120);

/**
 * `check()`'s first truthy answer, asked every 100 ms, or its last answer
 * once `bound` ({@link BOUND_MS} unless given) has passed: for a wait the test asserts on after it,
 * so that a miss fails with the assertion's own message.
 */
export async function settled(check, bound = BOUND_MS) {
  const end = Date.now() + bound;
  for (;;) {
    const value = await check();
    if (value || Date.now() > end) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** `check()`'s first truthy answer, asked every 100 ms; `message` thrown once `bound` ({@link BOUND_MS} unless given) has passed. */
export async function eventually(check, message = 'the page never got there', bound = BOUND_MS) {
  const value = await settled(check, bound);
  if (!value) throw new Error(message);
  return value;
}

/**
 * Settings › Catalogue (runner/settings.html, the redesign of 2026-12-19,
 * step 5), where a person adds a catalogue repository; what the repositories
 * offer is the developer page runner/catalogue.html. Opens it, waits for its
 * repositories, and returns the tab.
 */
export async function settingsCatalogue(world) {
  const tab = await world.browser.page('runner/settings.html#catalogue');
  await eventually(() => world.browser.evaluate(tab, "Boolean(globalThis.IlContoCataloguePage) && document.getElementById('be-repos-empty') !== null"), 'Settings never opened');
  await world.browser.evaluate(tab, 'IlContoCataloguePage.ready.then(() => true)');
  return tab;
}

/** Adds repository `{ name, url, key }` in Settings `tab` (see settingsCatalogue), as a person does; what Settings' one status region then says. */
export async function addRepository(world, tab, { name, url, key }) {
  await world.browser.evaluate(tab, `(async () => {
    document.getElementById('be-repo-name').value = ${JSON.stringify(name)};
    document.getElementById('be-repo-url').value = ${JSON.stringify(url)};
    document.getElementById('be-repo-key').value = ${JSON.stringify(key)};
    return IlContoCataloguePage.addRepository();
  })()`);
  return world.browser.evaluate(tab, "document.getElementById('be-status').textContent");
}
