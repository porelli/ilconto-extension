// SPDX-License-Identifier: AGPL-3.0-or-later
// The pause's controls when things go wrong under them, in both browsers
// (the user's report of 2026-11-25: "The operation was aborted" in the
// popup and the side panel, and no Resume): a run going on where the
// person pauses, the pause loading the site's pages again, the side panel
// following the tabs, a background that started again (Chrome's worker
// asleep, Firefox's page loaded again), and the browser aborting the
// background's reads of the extension's own files. Whatever happens the
// controls say the pause as it is, Resume wherever something is paused,
// and never a raw error.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import { BROWSERS, FIXTURES, settled, Site, suite } from './harness.mjs';

const bank = () => new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
const URL_ = 'https://bank.example/accounts';
// What a skipped run says: its English, and its words' key for a page to word (ADR-1096).
const SKIPPED = 'paused by you in the extension';
const PAUSED = /^Paused on Example Bank, until you resume\. Nothing of the extension runs there\.$/;
const RUNS = /^The extension runs on Example Bank\.$/;
/** What the controls must never say: an exception's own words. */
const RAW = /abort|error|exception|undefined|null|TypeError|\bat\b.*:\d+/i;

for (const name of BROWSERS) {
  describe(`the pause's controls when things go wrong, in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
      world.sites.state.site = bank();
    });
    after(() => world.close());
    afterEach(async () => {
      await send({ ilcontoTest: 'faults', faults: {} });
      await send({ ilcontoTest: 'resume-all' });
    });

    const send = async (message) => {
      const answer = await world.browser.send(message);
      if (!answer.ok) throw new Error(answer.error);
      return answer.value;
    };
    const act = (message) => send({ ilcontoTest: 'action', message });
    const tabOf = async (url) => (await send({ ilcontoTest: 'tabs' })).filter((t) => t.url === url).sort((a, b) => b.id - a.id)[0];
    /** What a copy of the controls shows: the state, the status line, whether Resume is there. */
    const look = (tab) => world.browser.evaluate(tab, `(() => ({
      state: document.getElementById('be-pause-state').textContent,
      status: document.getElementById('be-pause-status').textContent,
      resume: !document.getElementById('be-resume').hidden,
    }))()`);
    /** The controls of `tab` once their state matches `want`, or what they show last. */
    async function shows(tab, want) {
      let got;
      await settled(async () => want.test((got = await look(tab)).state));
      return got;
    }
    /** Paused, with Resume, and nothing else said. */
    const pausedWell = (got, which) => {
      assert.match(got.state, PAUSED, which);
      assert.equal(got.resume, true, `${which}: Resume`);
      assert.equal(got.status, '', `${which}: nothing said`);
    };
    /** The popup and the side panel (a window of its own) on tab `tabId`. */
    async function both(tabId) {
      const popup = await world.browser.page('runner/popup.html');
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      await settled(() => world.browser.evaluate(panel, 'Boolean(globalThis.IlContoPanelScreens && globalThis.IlContoPanelPause)'));
      for (const [page, ui] of [[panel, 'IlContoPanelPause'], [popup, 'IlContoPopup']]) {
        await world.browser.evaluate(page, `${ui}.show({ id: ${tabId}, windowId: 0 }).then(() => true, () => true)`);
      }
      // The panel on the screen of the tab's site, where its pause is, as a sidebar beside the tab follows it;
      // its "Pause..." opened, as a person would (the usability review of 2026-12-11).
      await world.browser.evaluate(panel, `IlContoPanelScreens.followTab(${tabId}, { activated: true }).then(() => true)`);
      await settled(() => world.browser.evaluate(panel, "document.getElementById('be-screen-pause').offsetParent !== null"));
      // The popup's pause shows on the tab (folded under "Pause..." too) even when it can't name the tab's site.
      await settled(() => world.browser.evaluate(popup, "!document.getElementById('be-popup-pause').hidden"));
      for (const page of [panel, popup]) await world.browser.evaluate(page, "(() => { const m = document.getElementById('be-pause-more'); return m.hidden || m.open; })()") || await world.browser.click(page, '#be-pause-more-title');
      return { popup, panel, close: async () => { await world.browser.closeTab(popup); await world.browser.closeTab(panel); } };
    }
    async function bankPage() {
      const tab = await world.browser.open(URL_);
      return { tab, id: (await tabOf(URL_)).id };
    }

    test('pausing from the popup while a run goes on there: the run stops as paused, and both say the pause with Resume', async () => {
      const page = await bankPage();
      const { popup, panel, close } = await both(page.id);
      try {
        const id = await send({ ilcontoTest: 'run-start', tabId: page.id, adapter: { kind: 'bundled', id: 'test.slow' } });
        let running = null;
        await settled(async () => typeof (running = await send({ ilcontoTest: 'running' })) === 'number');
        assert.equal(typeof running, 'number', 'the run is going on');
        await world.browser.click(popup, '#be-pause-site');
        const ended = await send({ ilcontoTest: 'run-wait', id });
        assert.deepEqual(ended.report.skipped, { reason: 'paused', message: SKIPPED, words: { word: 'run_skipped_paused', params: {} } }, 'stopped because the person paused, not failed');
        pausedWell(await shows(popup, PAUSED), 'popup');
        pausedWell(await shows(panel, PAUSED), 'panel');
      } finally {
        await close();
        await world.browser.closeTab(page.tab);
      }
    });

    test('pausing as the page loads again (the pause loads it, and so does the person): both show Resume', async () => {
      const page = await bankPage();
      const { popup, panel, close } = await both(page.id);
      try {
        const reloading = world.browser.reload(page.tab).catch(() => {});
        await world.browser.click(panel, '#be-pause-site');
        await reloading;
        await world.browser.reload(page.tab).catch(() => {});
        pausedWell(await shows(popup, PAUSED), 'popup');
        pausedWell(await shows(panel, PAUSED), 'panel');
        await world.browser.click(popup, '#be-resume');
        assert.match((await shows(panel, RUNS)).state, RUNS);
        assert.equal((await look(popup)).status, '');
      } finally {
        await close();
        await world.browser.closeTab(page.tab);
      }
    });

    test('the side panel following the tabs: the paused site shows Resume each time its tab comes back', async () => {
      const page = await bankPage();
      // The panel in a tab of the window it follows (a sidebar's has none).
      const panel = await world.browser.page('sidepanel/panel.html');
      const other = await world.browser.open('https://broker.example/');
      try {
        await act({ action: 'pause', scope: 'site', tabId: page.id, until: 'resume' });
        for (let i = 0; i < 3; i += 1) {
          await world.browser.front(page.tab);
          pausedWell(await shows(panel, PAUSED), `panel, time ${i + 1}`);
          await world.browser.front(other);
          const there = await shows(panel, /^The extension runs on Example Broker\.$/);
          assert.match(there.state, /^The extension runs on Example Broker\.$/);
          assert.deepEqual([there.resume, there.status], [false, '']);
        }
      } finally {
        await world.browser.closeTab(other);
        await world.browser.closeTab(panel);
        await world.browser.closeTab(page.tab);
      }
    });

    test('after the background started again (Chrome\'s worker asleep, Firefox\'s page loaded again) the popup shows the pause, pauses and resumes', async () => {
      const page = await bankPage();
      try {
        await act({ action: 'pause', scope: 'site', tabId: page.id, until: 'resume' });
        await world.browser.restartBackground();
        let { popup, panel, close } = await both(page.id);
        pausedWell(await shows(popup, PAUSED), 'popup, paused before');
        pausedWell(await shows(panel, PAUSED), 'panel, paused before');
        await world.browser.click(popup, '#be-resume');
        assert.match((await shows(popup, RUNS)).state, RUNS);
        await close();
        await world.browser.restartBackground();
        ({ popup, panel, close } = await both(page.id));
        try {
          await world.browser.click(popup, '#be-pause-site');
          pausedWell(await shows(popup, PAUSED), 'popup, paused after');
          pausedWell(await shows(panel, PAUSED), 'panel, paused after');
        } finally {
          await close();
        }
      } finally {
        await world.browser.closeTab(page.tab);
      }
    });

    test("the background's start failed, its read of the adapters' list aborted: the pause still shows with Resume, nothing raw is said, and Resume works", async () => {
      const page = await bankPage();
      try {
        await act({ action: 'pause', scope: 'site', tabId: page.id, until: 'resume' });
        await send({ ilcontoTest: 'faults', faults: { 'runner/adapters/bundled.json': 3 } });
        await world.browser.restartBackground();
        const { popup, panel, close } = await both(page.id);
        try {
          for (const [tab, which] of [[popup, 'popup'], [panel, 'panel']]) {
            const got = await shows(tab, PAUSED);
            assert.doesNotMatch(got.status, RAW, `${which}: ${got.status}`);
            pausedWell(got, which);
          }
          await world.browser.click(panel, '#be-resume');
          for (const [tab, which] of [[popup, 'popup'], [panel, 'panel']]) {
            const got = await shows(tab, RUNS);
            assert.match(got.state, RUNS, which);
            assert.deepEqual([got.resume, got.status], [false, ''], which);
          }
          assert.equal(await send({ ilcontoTest: 'ready' }), true, 'the background is ready');
        } finally {
          await close();
        }
      } finally {
        await world.browser.closeTab(page.tab);
      }
    });

    test("pausing everywhere while the background can't read the sites it supports at first (aborted): the pause holds, Resume shows, nothing raw is said", async () => {
      const page = await bankPage();
      try {
        await send({ ilcontoTest: 'faults', faults: { 'runner/adapters/bundled.json': 4 } });
        await world.browser.restartBackground();
        const { popup, panel, close } = await both(page.id);
        try {
          for (const tab of [popup, panel]) assert.doesNotMatch((await look(tab)).status, RAW);
          await world.browser.click(popup, '#be-pause-all');
          const everywhere = /^Paused everywhere, until you resume\. Nothing of the extension runs on any site\.$/;
          for (const [tab, which] of [[popup, 'popup'], [panel, 'panel']]) {
            const got = await shows(tab, everywhere);
            assert.match(got.state, everywhere, which);
            assert.equal(got.resume, true, `${which}: Resume`);
            assert.doesNotMatch(got.status, RAW, `${which}: ${got.status}`);
          }
          assert.equal((await act({ action: 'pause-state', tabId: page.id })).paused.scope, 'everywhere');
        } finally {
          await close();
        }
      } finally {
        await world.browser.closeTab(page.tab);
      }
    });
  });
}
