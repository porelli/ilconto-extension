// SPDX-License-Identifier: AGPL-3.0-or-later
// The kill switch in both browsers (ADR-1002, the user's addition of
// 2026-11-24): a site the person paused gets no watcher (ADR-1021) and no guard
// rule (its page's requests pass untouched), no run starts there (by hand
// it is refused; scheduled or "Export all" it is skipped and reported as
// paused by the person), a run going on there stops at once, and Resume
// gives both back. "Pause everywhere" covers every adapter. The toolbar
// popup says so, with Resume, and the badge shows it; the popup opens at
// its size. The popup and the side panel have the same controls
// (runner/pause-ui.js, folded under "Pause...") on the tab's site (the
// redesign of 2026-12-19), and each shows at once what the other did; both
// can be used by keyboard. The last run's blocked hosts: folded under its
// last run, in the popup over its site (which sees its notice: the badge's
// "!" goes) and on that source's screen in the panel.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import { BROWSERS, example, expectedOf, FIXTURES, runOn, settled, Site, suite } from './harness.mjs';
import { MARKED } from './extension.mjs';
import { home, screen } from './exporting.mjs';

const bank = () => new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
const URL_ = 'https://bank.example/accounts';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// What a skipped run says: its English, and its words' key for a page to word (ADR-1096).
const SKIPPED = 'paused by you in the extension';
/** The popup's width, at least (runner/popup.css). */
const POPUP_MIN = 340;

for (const name of BROWSERS) {
  describe(`the pause in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
      world.sites.state.site = bank();
    });
    after(() => world.close());
    afterEach(() => send({ ilcontoTest: 'resume-all' }));

    const send = async (message) => {
      const answer = await world.browser.send(message);
      if (!answer.ok) throw new Error(answer.error);
      return answer.value;
    };
    const act = (message) => send({ ilcontoTest: 'action', message });
    // The newest tab at `url` (one just closed may still be listed).
    const tabOf = async (url) => (await send({ ilcontoTest: 'tabs' })).filter((t) => t.url === url).sort((a, b) => b.id - a.id)[0];
    const badge = async (tabId, want) => {
      let got;
      await settled(async () => (got = await send({ ilcontoTest: 'badge', tabId })) === want);
      return got;
    };
    const mark = (tab) => world.browser.evaluate(tab, 'document.documentElement.dataset.ilcontoInjected || null');
    /**
     * A page of `url`, and whether the watcher went into it: waited
     * for where one is expected (`want`), a while where none is.
     */
    async function visit(url, want = true) {
      const tab = await world.browser.open(url);
      let marked = want ? await settled(() => mark(tab)) : await mark(tab);
      if (!want) {
        // timing: none is expected, so a short window for one that would come late.
        await wait(500);
        marked = await mark(tab);
      }
      return { tab, marked, id: (await tabOf(url)).id };
    }
    const injected = async (url, want) => {
      const page = await visit(url, want);
      await world.browser.closeTab(page.tab);
      return page.marked !== null;
    };
    const evil = async (tab) => world.browser.evaluate(tab, "fetch('https://evil.example/from-paused').then((r) => r.status, () => 'blocked')");

    test('the examples\' sites get the watcher when nothing is paused', async () => {
      assert.equal(await send({ ilcontoTest: 'ready' }), true);
      for (const host of MARKED) assert.equal(await injected(`https://${host}/`, true), true, host);
    });

    test('a paused site gets nothing of the extension, and Resume gives it back', async () => {
      const page = await visit(URL_);
      try {
        assert.equal(page.marked, '1');
        await act({ action: 'pause', scope: 'site', tabId: page.id, until: 'resume' });
        const state = await act({ action: 'pause-state', tabId: page.id });
        assert.equal(state.paused.scope, 'site');
        assert.equal(state.paused.label, 'Example Bank');
        // The open page loaded again, without the watcher.
        await wait(500);
        assert.equal(await badge(page.id, 'off'), 'off');
        assert.equal(await world.browser.evaluate(page.tab, 'document.documentElement.dataset.ilcontoInjected || null'), null);
      } finally {
        await world.browser.closeTab(page.tab);
      }
      assert.equal(await injected(URL_, false), false, 'paused: no watcher');
      assert.equal(await injected('https://broker.example/', true), true, 'another site is not paused');
      // No run starts there; no rule applies; the page's requests pass untouched.
      const paused = await visit(URL_, false);
      try {
        const refused = await world.browser.send({ ilcontoTest: 'run', tabId: paused.id, adapter: { kind: 'bundled', id: 'example.example-bank' } });
        assert.equal(refused.ok, false);
        assert.match(refused.error, /you paused the extension on Example Bank: resume it from the extension's toolbar button/);
        assert.deepEqual(await send({ ilcontoTest: 'rules' }), []);
        const from = world.sites.log.length;
        assert.equal(await evil(paused.tab), 404);
        assert.equal(world.sites.log.slice(from).filter((e) => e.url === 'https://evil.example/from-paused').length, 1);
        const state = await act({ action: 'pause-state', tabId: paused.id });
        await act({ action: 'resume', id: state.paused.id });
        assert.equal(await badge(paused.id, ''), '');
      } finally {
        await world.browser.closeTab(paused.tab);
      }
      // Resumed: the watcher, and the runs with their guard.
      assert.equal(await injected(URL_, true), true);
      const ex = example('example-bank');
      try {
        const report = await runOn(world, { site: ex.site, url: ex.setup.page.url, setup: ex.setup.page, adapter: { kind: 'bundled', id: 'example.example-bank' }, since: ex.setup.since });
        assert.deepEqual(expectedOf(report), ex.expected);
      } finally {
        world.sites.state.site = bank();
      }
    });

    test('a scheduled run, or one of Export all, on a paused site is skipped and reported as paused by the person', async () => {
      const page = await visit(URL_);
      try {
        await act({ action: 'pause', scope: 'site', tabId: page.id, until: 'hour' });
        for (const trigger of ['scheduled', 'update-all']) {
          const report = await send({ ilcontoTest: 'run', url: URL_, adapter: { kind: 'bundled', id: 'example.example-bank' }, trigger });
          assert.deepEqual(report.skipped, { reason: 'paused', message: SKIPPED, words: { word: 'run_skipped_paused', params: {} } });
          assert.equal(report.result, null);
          assert.deepEqual(report.adapter, { kind: 'bundled', id: 'example.example-bank', version: '1.0.0' });
        }
        const state = await act({ action: 'pause-state', tabId: page.id });
        assert.equal(typeof state.paused.until, 'number', 'for an hour');
        await act({ action: 'resume', id: state.paused.id });
        // Resumed, a scheduled run opens its own tab and runs.
        const tabs = (await send({ ilcontoTest: 'tabs' })).length;
        const report = await send({ ilcontoTest: 'run', url: URL_, adapter: { kind: 'bundled', id: 'test.undeclared-host' }, trigger: 'scheduled' });
        assert.equal(report.result.reason, 'host_not_declared');
        assert.equal((await send({ ilcontoTest: 'tabs' })).length, tabs, 'its tab closed');
      } finally {
        await world.browser.closeTab(page.tab);
      }
    });

    test('a run going on stops at once when its site is paused, its guard and tab gone', async () => {
      const page = await visit(URL_);
      try {
        const id = await send({ ilcontoTest: 'run-start', tabId: page.id, adapter: { kind: 'bundled', id: 'test.slow' } });
        let running = null;
        await settled(async () => typeof (running = await send({ ilcontoTest: 'running' })) === 'number');
        assert.ok((await send({ ilcontoTest: 'rules' })).length > 0);
        await wait(500);
        const at = Date.now();
        await act({ action: 'pause', scope: 'site', tabId: page.id, until: 'restart' });
        const ended = await send({ ilcontoTest: 'run-wait', id });
        assert.ok(Date.now() - at < 5000, 'at once');
        assert.deepEqual(ended.report.skipped, { reason: 'paused', message: SKIPPED, words: { word: 'run_skipped_paused', params: {} } });
        assert.deepEqual(await send({ ilcontoTest: 'rules' }), []);
        assert.equal((await send({ ilcontoTest: 'tabs' })).some((t) => t.id === running), false, "the run's tab closed");
        const state = await act({ action: 'pause-state', tabId: page.id });
        assert.equal(state.paused.until, 'restart');
        await act({ action: 'resume', id: state.paused.id });
      } finally {
        await world.browser.closeTab(page.tab);
      }
    });

    test('"Pause everywhere" covers every adapter and every site', async () => {
      const page = await visit(URL_);
      try {
        await act({ action: 'pause', scope: 'everywhere', until: 'resume' });
        for (const host of MARKED) assert.equal(await injected(`https://${host}/`, false), false, host);
        for (const which of ['example-bank', 'example-broker', 'example-store']) {
          const ex = example(which);
          const report = await send({ ilcontoTest: 'run', url: ex.setup.page.url, adapter: { kind: 'bundled', id: `example.${which}` }, trigger: 'scheduled' });
          assert.deepEqual(report.skipped, { reason: 'paused', message: SKIPPED, words: { word: 'run_skipped_paused', params: {} } }, which);
        }
        const refused = await world.browser.send({ ilcontoTest: 'run', tabId: page.id, adapter: { kind: 'bundled', id: 'test.page-bypass' } });
        assert.match(refused.error, /you paused the extension everywhere/);
        assert.equal(await badge(page.id, 'off'), 'off');
        await act({ action: 'resume', id: 'everywhere' });
      } finally {
        await world.browser.closeTab(page.tab);
      }
      for (const host of MARKED) assert.equal(await injected(`https://${host}/`, true), true, host);
    });

    test('the toolbar popup opens at its size, at 100% and at 200% zoom', async () => {
      const popup = await world.browser.page('runner/popup.html');
      const size = () => world.browser.evaluate(popup, `(() => {
        const doc = document.documentElement;
        // Its foot: the last of what it shows (the build's id is on the developer pages since 2026-12-19).
        const last = [...document.body.children].filter((e) => e.tagName !== 'SCRIPT' && e.checkVisibility()).at(-1).getBoundingClientRect();
        return { body: document.body.getBoundingClientRect().width, width: doc.scrollWidth, height: doc.scrollHeight, client: doc.clientWidth, view: innerHeight, bottom: last.bottom + scrollY, font: parseFloat(getComputedStyle(document.body).fontSize) };
      })()`);
      try {
        // A popup starts tiny and grows to its document's size (Chrome's and
        // Firefox's both, up to 800x600): the document must have that size
        // in a tiny viewport, with all of the popup in it.
        await world.browser.viewport(popup, 25, 25);
        const tiny = await size();
        assert.ok(tiny.body >= POPUP_MIN, `width ${tiny.body}`);
        assert.ok(tiny.width >= POPUP_MIN, `document width ${tiny.width}`);
        // scrollHeight is whole pixels (Firefox rounds a fractional bottom down).
        assert.ok(tiny.height >= Math.floor(tiny.bottom) && tiny.bottom > 120, `document height ${tiny.height}, its content ${tiny.bottom}`);
        assert.ok(tiny.font >= 14, `font ${tiny.font}px`);
        // At 200% zoom the popup's 800x600 is 400x300 CSS pixels: it fits
        // the width, and scrolls to the rest.
        await world.browser.viewport(popup, 400, 300);
        const zoomed = await size();
        assert.ok(zoomed.width <= zoomed.client, `no sideways scroll: ${zoomed.width} in ${zoomed.client}`);
        const bottom = await world.browser.evaluate(popup, `(() => { document.scrollingElement.scrollTop = 1e6; return [...document.body.children].filter((e) => e.tagName !== 'SCRIPT' && e.checkVisibility()).at(-1).getBoundingClientRect().bottom; })()`);
        assert.ok(bottom <= zoomed.view, `its foot is reached: ${bottom} in ${zoomed.view}`);
      } finally {
        await world.browser.closeTab(popup);
      }
    });

    test('the toolbar popup pauses this site and says so, with Resume', async () => {
      const page = await visit(URL_);
      const popup = await world.browser.page('runner/popup.html');
      const text = (id) => world.browser.evaluate(popup, `document.getElementById(${JSON.stringify(id)}).textContent`);
      const hidden = (id) => world.browser.evaluate(popup, `document.getElementById(${JSON.stringify(id)}).hidden`);
      try {
        await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${page.id}, windowId: 0 }).then(() => true)`);
        assert.equal(await text('be-pause-state'), 'The extension runs on Example Bank.');
        assert.equal(await text('be-pause-site'), 'Pause on Example Bank');
        await world.browser.evaluate(popup, `(async () => { document.getElementById('be-until').value = 'hour'; await IlContoPopup.pause('site'); return true; })()`);
        assert.match(await text('be-pause-state'), /^Paused on Example Bank, until \d\d:\d\d\. Nothing of the extension runs there\.$/);
        assert.equal(await hidden('be-resume'), false);
        assert.equal(await hidden('be-pause-site'), true);
        await world.browser.evaluate(popup, 'IlContoPopup.resume().then(() => true)');
        assert.equal(await text('be-pause-state'), 'The extension runs on Example Bank.');
        assert.equal(await hidden('be-resume'), true);
      } finally {
        await world.browser.closeTab(popup);
        await world.browser.closeTab(page.tab);
      }
    });

    test("the popup over the site shows what its last run blocked, folded under that run, and the badge's \"!\" goes", async () => {
      const page = await visit(URL_);
      const report = await send({ ilcontoTest: 'run', tabId: page.id, adapter: { kind: 'bundled', id: 'test.page-trackers' } });
      assert.ok(report.notice);
      assert.equal(await badge(page.id, '!'), '!');
      const popup = await world.browser.page('runner/popup.html');
      try {
        await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${page.id}, windowId: 0 }).then(() => true)`);
        // The site script that ran there last is the popup's: its name, then what its run blocked, folded.
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-popup-name').textContent"), 'Test: a page with trackers');
        const blocked = await settled(() => world.browser.evaluate(popup, `(() => {
          const d = document.querySelector('#be-popup-blocked > details');
          return d && { open: d.open, summary: d.querySelector('summary').textContent, hosts: [...d.querySelectorAll('li .be-activity-host')].map((n) => n.textContent) };
        })()`));
        assert.equal(blocked.open, false);
        assert.match(blocked.summary, /^(Blocked as usual: \d+ hosts?|⚠\u00a0\d+ unexpected hosts? blocked)$/);
        assert.ok(blocked.hosts.includes('tracker.example'), JSON.stringify(blocked.hosts));
        // Shown: its notice is seen, the badge's "!" goes; nothing of the old notice's own block in the popup.
        assert.equal(await badge(page.id, ''), '');
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-notice') === null"), true);
      } finally {
        await world.browser.closeTab(popup);
        await world.browser.closeTab(page.tab);
      }
    });
    /**
     * The popup and the side panel, both on the tab `tabId`: the panel in a
     * window of its own, as a sidebar beside the tabs (it follows its
     * window's active tab: the tabs the test opens and brings to the front
     * are in the other, so the popup opens first).
     */
    async function both(tabId) {
      const popup = await world.browser.page('runner/popup.html');
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      await settled(() => world.browser.evaluate(panel, 'Boolean(globalThis.IlContoPanelScreens && globalThis.IlContoPanelPause)'));
      // The panel follows the tab as a sidebar beside it does: the pause, and the screen of its site, where the pause is shown.
      await world.browser.evaluate(panel, `IlContoPanelPause.show({ id: ${tabId}, windowId: 0 }).then(() => IlContoPanelScreens.followTab(${tabId}, { activated: true })).then(() => true)`);
      await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${tabId}, windowId: 0 }).then(() => true)`);
      await settled(() => world.browser.evaluate(panel, "!document.getElementById('be-screen-pause').hidden && document.getElementById('be-screen-pause').offsetParent !== null"));
      // Their "Pause..." opened, as a person would (the usability review of 2026-12-11).
      for (const page of [panel, popup]) await world.browser.evaluate(page, "(() => { const m = document.getElementById('be-pause-more'); return m.hidden || m.open; })()") || await world.browser.click(page, '#be-pause-more-title');
      return { panel, popup, close: async () => { await world.browser.closeTab(popup); await world.browser.closeTab(panel); } };
    }
    const textOf = (tab, id) => world.browser.evaluate(tab, `document.getElementById(${JSON.stringify(id)}).textContent`);
    const hiddenOf = (tab, id) => world.browser.evaluate(tab, `document.getElementById(${JSON.stringify(id)}).hidden`);
    /** `id`'s text once it matches `want` (a change shown without asking), or its last. */
    async function becomes(tab, id, want) {
      let got;
      await settled(async () => want.test(got = await textOf(tab, id)));
      return got;
    }
    const RUNS = /^The extension runs on Example Bank\.$/;

    test('the side panel shows the pause and drives it, and each shows at once what the other did', async () => {
      const page = await visit(URL_);
      const { panel, popup, close } = await both(page.id);
      try {
        assert.equal(await textOf(panel, 'be-pause-state'), 'The extension runs on Example Bank.');
        assert.equal(await textOf(panel, 'be-pause-site'), 'Pause on Example Bank');
        assert.deepEqual(await world.browser.evaluate(panel, "[...document.getElementById('be-until').options].map((o) => o.textContent)"), ['Until I resume', 'For 1 hour', 'Until the browser restarts']);
        // Paused from the panel: the popup says so.
        await world.browser.click(panel, '#be-pause-site');
        assert.match(await becomes(popup, 'be-pause-state', /^Paused/), /^Paused on Example Bank, until you resume\. Nothing of the extension runs there\.$/);
        assert.match(await textOf(panel, 'be-pause-state'), /^Paused on Example Bank, until you resume\./);
        assert.equal(await hiddenOf(popup, 'be-resume'), false);
        assert.equal((await act({ action: 'pause-state', tabId: page.id })).paused.scope, 'site');
        // Resumed from the popup: the panel says so.
        await world.browser.click(popup, '#be-resume');
        assert.match(await becomes(panel, 'be-pause-state', RUNS), RUNS);
        assert.equal(await hiddenOf(panel, 'be-resume'), true);
        // Everywhere for an hour from the popup; resumed from the panel.
        await world.browser.evaluate(popup, "document.getElementById('be-until').value = 'hour'; true");
        await world.browser.click(popup, '#be-pause-all');
        assert.match(await becomes(panel, 'be-pause-state', /^Paused/), /^Paused everywhere, until \d\d:\d\d\. Nothing of the extension runs on any site\.$/);
        assert.equal(await hiddenOf(panel, 'be-pause-choose'), true);
        await world.browser.click(panel, '#be-resume');
        assert.match(await becomes(popup, 'be-pause-state', RUNS), RUNS);
        assert.equal((await act({ action: 'pause-state', tabId: page.id })).paused, null);
      } finally {
        await close();
        await world.browser.closeTab(page.tab);
      }
    });

    test("the last run's blocked hosts: under its last run in the popup, and in the side panel only on that source's screen, folded", async () => {
      const page = await visit(URL_);
      const report = await send({ ilcontoTest: 'run', tabId: page.id, adapter: { kind: 'bundled', id: 'test.page-trackers' } });
      assert.ok(report.notice);
      const { panel, popup, close } = await both(page.id);
      try {
        assert.equal(await settled(() => world.browser.evaluate(popup, "Boolean(document.querySelector('#be-popup-blocked > details'))")), true);
        // Neither has a notice of its own: what was blocked is said under the run's result.
        assert.equal(await world.browser.evaluate(panel, "document.getElementById('be-notice') === null"), true);
        await screen(world, panel, 'bundled:test.page-trackers');
        const blocked = await settled(() => world.browser.evaluate(panel, `(() => {
          const d = document.getElementById('be-screen-blocked');
          return d && { open: d.open, inResult: document.getElementById('be-result').contains(d), summary: d.querySelector('summary').textContent, hosts: [...d.querySelectorAll('li .be-activity-host')].map((n) => n.textContent) };
        })()`));
        assert.equal(blocked.open, false);
        assert.equal(blocked.inResult, true);
        assert.match(blocked.summary, /^(Blocked as usual: \d+ hosts?|⚠\u00a0\d+ unexpected hosts? blocked)$/);
        for (const b of report.notice.blocked) assert.ok(blocked.hosts.includes(b.host), `${b.host} in ${JSON.stringify(blocked.hosts)}`);
        // Another source's screen: nothing of it.
        await home(world, panel);
        assert.equal(await world.browser.evaluate(panel, "document.getElementById('be-screen-blocked') === null || document.getElementById('be-source').hidden"), true);
        // Seen, the popup having shown it: the badge's "!" goes (the screen keeps what was blocked, folded).
        assert.equal(await badge(page.id, ''), '');
      } finally {
        await close();
        await world.browser.closeTab(page.tab);
      }
    });

    test('the controls are labelled and reached by keyboard in order, in the popup and the panel', async () => {
      const page = await visit(URL_);
      const { panel, popup, close } = await both(page.id);
      const focused = (tab) => world.browser.evaluate(tab, 'document.activeElement.id');
      /** Where the keyboard is once it is on `want` (it moves when the answer is shown), or its last place. */
      async function focusGoes(tab, want) {
        let got;
        await settled(async () => (got = await focused(tab)) === want);
        return got;
      }
      /** The ids the keyboard reaches from `first` on, `n` of them. */
      async function order(tab, first, n) {
        await world.browser.front(tab);
        await world.browser.evaluate(tab, `document.getElementById(${JSON.stringify(first)}).focus(); true`);
        const ids = [await focused(tab)];
        while (ids.length < n) {
          await world.browser.press(tab, 'Tab');
          ids.push(await focused(tab));
        }
        return ids;
      }
      try {
        for (const tab of [popup, panel]) {
          const labels = await world.browser.evaluate(tab, `(() => {
            const named = (id) => (document.getElementById(id).textContent || '').trim();
            const pause = document.getElementById('be-pause');
            const section = pause.closest('section');
            // The panel's screen's Now, named by its source (its one status region the screen's); the popup's own region.
            return {
              section: section && named(section.getAttribute('aria-labelledby')),
              select: [...document.getElementById('be-until').labels].map((l) => l.textContent),
              status: document.getElementById('be-pause-state').getAttribute('role'),
              buttons: [...pause.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.textContent.trim()),
              notice: document.getElementById('be-notice'),
            };
          })()`);
          const screenName = tab === panel ? await textOf(panel, 'be-screen-name') : null;
          assert.deepEqual(labels, { section: screenName, select: ['For how long'], status: null, buttons: ['Pause on Example Bank', 'Pause everywhere'], notice: null });
        }
        // The popup: Open the panel, then "Pause..." and what it folds, last (the redesign of 2026-12-19).
        assert.deepEqual(await order(popup, 'be-open-panel', 5), ['be-open-panel', 'be-pause-more-title', 'be-until', 'be-pause-site', 'be-pause-all']);
        assert.deepEqual(await order(panel, 'be-until', 3), ['be-until', 'be-pause-site', 'be-pause-all']);
        // Paused by keyboard: the keyboard goes to Resume, first in the order; Enter resumes.
        for (const [tab, other, which] of [[popup, panel, 'popup'], [panel, popup, 'panel']]) {
          await world.browser.front(tab);
          await world.browser.evaluate(tab, "document.getElementById('be-pause-site').focus(); true");
          assert.equal(await focused(tab), 'be-pause-site', which);
          await world.browser.press(tab, 'Enter');
          assert.match(await becomes(tab, 'be-pause-state', /^Paused/), /^Paused on Example Bank/, which);
          assert.match(await becomes(other, 'be-pause-state', /^Paused/), /^Paused on Example Bank/);
          assert.equal(await focusGoes(tab, 'be-resume'), 'be-resume');
          // In both, "Pause..." (open) comes before what it folds.
          assert.deepEqual(await order(tab, 'be-resume', 3), ['be-resume', 'be-pause-more-title', 'be-until'], which);
          await world.browser.evaluate(tab, "document.getElementById('be-resume').focus(); true");
          await world.browser.press(tab, 'Enter');
          assert.match(await becomes(tab, 'be-pause-state', RUNS), RUNS);
          assert.match(await becomes(other, 'be-pause-state', RUNS), RUNS);
          assert.equal(await focusGoes(tab, 'be-pause-site'), 'be-pause-site');
        }
      } finally {
        await close();
        await world.browser.closeTab(page.tab);
      }
    });
  });
}
