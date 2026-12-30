// SPDX-License-Identifier: AGPL-3.0-or-later
// What the export tests share (tests/browser/export.e2e.mjs, sources.e2e.mjs):
// the three examples' sites served at once, the person signed in to them,
// the extension connected to an Il Conto, the examples added as sources,
// and Export all run to its end, through the background's actions.

import assert from 'node:assert/strict';

import { BOUND_MS, eventually, example, settled } from './harness.mjs';
import { Sites } from './sites.mjs';

export const STRICT = "default-src 'self' https://*.example; script-src 'self'; object-src 'none'";
export const NAMES = ['example-bank', 'example-broker', 'example-store'];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One of the background's actions, as the export page sends it. */
export async function action(world, message) {
  const answer = await world.browser.send({ ilcontoTest: 'action', message });
  if (!answer.ok) throw new Error(answer.error);
  return answer.value;
}

/** The three examples' sites at once, the store's page sending the header its adapter captures. */
export function serve(world) {
  const examples = NAMES.map(example);
  world.sites.state.site = new Sites(examples.map((e) => e.site));
  world.sites.state.csp = STRICT;
  const store = examples[2];
  const origin = new URL(store.setup.page.url).origin;
  const sent = store.setup.page.sent_headers;
  world.sites.state.pages.set(`${origin}/__test/app.js`, {
    status: 200,
    type: 'text/javascript',
    body: Buffer.from(sent.map((h) => `fetch(${JSON.stringify(`https://${h.host}/graphql`)}, { method: 'POST', headers: { ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)}, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'query Ping { ping }' }) }).catch(() => {});`).join('\n')),
  });
  world.sites.state.inject = (url) => (url.origin === origin ? '<script src="/__test/app.js"></script>' : '');
  return examples;
}

/** The person signed in to `ex`'s site: its storage as Il Conto's harness sets it (or emptied). */
export async function signedIn(world, ex, yes = true) {
  const tab = await world.browser.open(ex.setup.page.url);
  const { local, session } = yes ? ex.site.storage(ex.setup.page) : { local: {}, session: {} };
  await world.browser.evaluate(tab, `(() => {
    localStorage.clear();
    sessionStorage.clear();
    for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v);
    for (const [k, v] of Object.entries(${JSON.stringify(session)})) sessionStorage.setItem(k, v);
    return true;
  })()`);
  await world.browser.closeTab(tab);
}

/** Connects the extension to `instance`: the code, approved there, then the background's polls. */
export async function connect(world, instance) {
  const started = await action(world, { action: 'ilconto-connect', url: instance.url });
  assert.match(started.user_code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(new URL(started.verification_uri_complete).origin, instance.url);
  assert.equal((await action(world, { action: 'ilconto-poll' })).status, 'pending');
  await instance.approve(started.user_code);
  // Polled at the interval Il Conto gave.
  await eventually(async () => {
    await sleep(started.interval * 1000 + 100);
    return (await action(world, { action: 'ilconto-poll' })).status === 'connected';
  }, 'never connected');
}

/** Adds the examples as sources, each on its harness page, its first export from the harness's day. */
export async function addSources(world, examples) {
  for (const ex of examples) {
    await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: ex.manifest.id }, url: ex.setup.page.url, from: ex.setup.since });
  }
}

/** Source `key`'s files as "Save files" gets them: each asked for part by part, then whole. */
export async function savedFiles(world, k) {
  const files = await action(world, { action: 'export-files', key: k });
  const out = [];
  for (const [index, file] of files.entries()) {
    const parts = [];
    for (let part = 0; part < file.parts; part += 1) parts.push(await action(world, { action: 'export-file-part', key: k, index, part }));
    out.push({ name: file.name, type: file.type, [file.encoding]: parts.join('') });
  }
  return out;
}

/** Until `fn()` answers something truthy, or its last answer once BOUND_MS has passed (for the test to assert on). */
export const until = (fn) => settled(fn);

/** Runs "Export all" (or those `keys` name) and waits for its end. */
export async function exportAll(world, options) {
  await action(world, { action: 'export-all', ...options });
  return eventually(async () => {
    const state = await action(world, { action: 'export-state' });
    return !state.running && state;
    // A whole export runs every source's pages: it had 5 minutes before
    // the waits were bounded by time, and keeps them.
  }, 'the export never ended', Math.max(BOUND_MS, 300_000));
}

export const key = (ex) => `bundled:${ex.manifest.id}`;

/**
 * The side panel's screen of source or site script `k` (runner/panel-sources.js), as a
 * person reaches it: its line on the home, or another site script of the tab's site on the
 * screen shown, clicked ("All sources" first when neither is there); waits until it shows.
 */
export function screen(world, panel, k) {
  return eventually(() => world.browser.evaluate(panel, `(() => {
    const k = ${JSON.stringify(k)};
    const shown = !document.getElementById('be-source').hidden;
    if (shown && globalThis.IlContoPanelScreens && IlContoPanelScreens.current === k) return true;
    const b = [...document.querySelectorAll('#be-now .be-screen-others button, #be-home-list .be-home-source')].find((n) => n.getAttribute('data-key') === k && n.offsetParent !== null);
    if (b) b.click();
    else if (shown) document.getElementById('be-back').click();
    return false;
  })()`), `the panel never showed the screen of ${k}`);
}

/** The side panel's home, as a person goes back to it ("All sources"); waits until it shows. */
export function home(world, panel) {
  return until(() => world.browser.evaluate(panel, `(() => {
    if (!document.getElementById('be-home').hidden) return true;
    document.getElementById('be-back').click();
    return false;
  })()`));
}

/**
 * Where Export all (and each source's own export) sends, as Settings ›
 * Updating keeps it (runner/export-page.js's OUTPUTS_KEY, the redesign of
 * 2026-12-19, step 5): set on extension page `page`, which then hears it as
 * it hears Settings' change from another page (a storage event: a page
 * hears none of its own). Answers what the page now says it sends to.
 */
export function goesTo(world, page, to) {
  return world.browser.evaluate(page, `(() => {
    const value = ${JSON.stringify(JSON.stringify({ ilconto: to.ilconto === true, files: to.files === true }))};
    localStorage.setItem('ilconto.outputs', value);
    window.dispatchEvent(new StorageEvent('storage', { key: 'ilconto.outputs', newValue: value }));
    return IlContoExportPage.chosen();
  })()`);
}
