// SPDX-License-Identifier: AGPL-3.0-or-later
// What the browser tests share: one test build, the synthetic sites, one
// browser per suite, and a run of an adapter on a tab of it, as the panel
// asks the background for one.

import fs from 'node:fs';
import path from 'node:path';

import { killBrowsers, launch } from './browsers.mjs';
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
  let browser;
  try {
    browser = await launch(name, { extension: name === 'chromium' ? built.chrome : built.firefox, proxyPort: sites.proxyPort, prefs, locale, args });
  } catch (e) {
    // The suite's before() fails with the browser's own error, and its sites end with it: left
    // listening, they kept the file running after its suite failed, until the bound on a file
    // (CI's run 52687790608, a worker that never came: 29 minutes lost, the job at its limit).
    await sites.close();
    built.remove();
    throw e;
  }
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
 * How long one test file may run (`ILCONTO_TEST_FILE_SECS`, default 900 s):
 * then it fails, saying so, its browsers killed. A browser that never
 * answers a command kept runs waiting for days on the build hosts, each
 * holding a slot (2026-12-30). The slowest file (stores.e2e.mjs) takes
 * about 265 s on GitHub's runners in one browser, 340 s on a build host with
 * every core busy (2026-12-30); 900 s leaves room for a
 * slower one while a hung file still leaves the rest of the suite its time
 * in CI's 45 min job (1800 s didn't: run 52687790608 ended at 44:58).
 * Each wait has its own bound ({@link BOUND_MS}); this is only the last stop.
 */
export const FILE_MS = 1000 * (Number(process.env.ILCONTO_TEST_FILE_SECS) || 900);
setTimeout(() => {
  process.stderr.write(`\n${path.relative(process.cwd(), process.argv[1] || 'this test file')} still ran after ${FILE_MS / 1000} s (ILCONTO_TEST_FILE_SECS): stopped, its browsers killed\n`);
  killBrowsers();
  process.exit(1);
}, FILE_MS).unref();

/**
 * `check()`'s first truthy answer, asked every 100 ms, or its last answer
 * once `bound` ({@link BOUND_MS} unless given) has passed: for a wait the test asserts on after it,
 * so that a miss fails with the assertion's own message. A check still
 * asking when the bound passes leaves the last answer that came (on a loaded
 * host one often is: a lost answer made a wait end in undefined, and the
 * test in a TypeError instead of its assertion, 2026-12-31); undefined only
 * when no check ever answered.
 */
export async function settled(check, bound = BOUND_MS) {
  const end = Date.now() + bound;
  let last;
  for (;;) {
    const answer = await within(check(), end);
    if (answer === LATE) return last;
    last = answer;
    if (last || Date.now() > end) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** What {@link within} answers for a check still asking at its end. */
const LATE = Symbol('late');

/**
 * What `answer` (a check's) resolves to, or LATE once `end` passed
 * first: a check that never answers (a page's promise that never settles)
 * ends its wait at the wait's own bound, with the wait's own message.
 */
async function within(answer, end) {
  let timer;
  const late = new Promise((r) => {
    timer = setTimeout(() => r(LATE), Math.max(0, end - Date.now()));
  });
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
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
