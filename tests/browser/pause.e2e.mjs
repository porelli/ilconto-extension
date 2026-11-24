// SPDX-License-Identifier: AGPL-3.0-or-later
// The kill switch in both browsers (ADR-1002, the user's addition of
// 2026-11-24): a site the person paused gets no content script and no guard
// rule (its page's requests pass untouched), no run starts there (by hand
// it is refused; scheduled or "Update all" it is skipped and reported as
// paused by the person), a run going on there stops at once, and Resume
// gives both back. "Pause everywhere" covers every adapter. The toolbar
// popup says so, with Resume, and the badge shows it.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import { BROWSERS, example, expectedOf, FIXTURES, runOn, Site, suite } from './harness.mjs';
import { MARKED } from './extension.mjs';

const bank = () => new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
const URL_ = 'https://bank.example/accounts';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const SKIPPED = 'paused by you in the extension';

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
      for (let i = 0; i < 50; i += 1) {
        got = await send({ ilcontoTest: 'badge', tabId });
        if (got === want) return got;
        await wait(100);
      }
      return got;
    };
    const mark = (tab) => world.browser.evaluate(tab, 'document.documentElement.dataset.ilcontoInjected || null');
    /**
     * A page of `url`, and whether a content script went into it: waited
     * for where one is expected (`want`), a while where none is.
     */
    async function visit(url, want = true) {
      const tab = await world.browser.open(url);
      let marked = await mark(tab);
      for (let i = 0; want && marked === null && i < 50; i += 1) {
        await wait(100);
        marked = await mark(tab);
      }
      if (!want) {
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

    test('the examples\' sites get the content script when nothing is paused', async () => {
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
        // The open page loaded again, without the content script.
        await wait(500);
        assert.equal(await badge(page.id, 'off'), 'off');
        assert.equal(await world.browser.evaluate(page.tab, 'document.documentElement.dataset.ilcontoInjected || null'), null);
      } finally {
        await world.browser.closeTab(page.tab);
      }
      assert.equal(await injected(URL_, false), false, 'paused: no content script');
      assert.equal(await injected('https://broker.example/', true), true, 'another site is not paused');
      if (name === 'chromium') {
        const registered = await send({ ilcontoTest: 'registered' });
        assert.ok(registered.every((r) => r.excludeMatches.includes('https://bank.example/*')));
      }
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
      // Resumed: the content script, and the runs with their guard.
      assert.equal(await injected(URL_, true), true);
      const ex = example('example-bank');
      try {
        const report = await runOn(world, { site: ex.site, url: ex.setup.page.url, setup: ex.setup.page, adapter: { kind: 'bundled', id: 'example.example-bank' }, since: ex.setup.since });
        assert.deepEqual(expectedOf(report), ex.expected);
      } finally {
        world.sites.state.site = bank();
      }
    });

    test('a scheduled run, or one of Update all, on a paused site is skipped and reported as paused by the person', async () => {
      const page = await visit(URL_);
      try {
        await act({ action: 'pause', scope: 'site', tabId: page.id, until: 'hour' });
        for (const trigger of ['scheduled', 'update-all']) {
          const report = await send({ ilcontoTest: 'run', url: URL_, adapter: { kind: 'bundled', id: 'example.example-bank' }, trigger });
          assert.deepEqual(report.skipped, { reason: 'paused', message: SKIPPED });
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
        for (let i = 0; i < 100 && typeof running !== 'number'; i += 1) {
          running = await send({ ilcontoTest: 'running' });
          await wait(100);
        }
        assert.ok((await send({ ilcontoTest: 'rules' })).length > 0);
        await wait(500);
        const at = Date.now();
        await act({ action: 'pause', scope: 'site', tabId: page.id, until: 'restart' });
        const ended = await send({ ilcontoTest: 'run-wait', id });
        assert.ok(Date.now() - at < 5000, 'at once');
        assert.deepEqual(ended.report.skipped, { reason: 'paused', message: SKIPPED });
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
          assert.deepEqual(report.skipped, { reason: 'paused', message: SKIPPED }, which);
        }
        const refused = await world.browser.send({ ilcontoTest: 'run', tabId: page.id, adapter: { kind: 'bundled', id: 'test.page-bypass' } });
        assert.match(refused.error, /you paused the extension everywhere/);
        assert.equal(await badge(page.id, 'off'), 'off');
        if (name === 'chromium') assert.deepEqual(await send({ ilcontoTest: 'registered' }), []);
        await act({ action: 'resume', id: 'everywhere' });
      } finally {
        await world.browser.closeTab(page.tab);
      }
      for (const host of MARKED) assert.equal(await injected(`https://${host}/`, true), true, host);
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

    test("the popup shows the last run's notice until it is dismissed", async () => {
      const page = await visit(URL_);
      const report = await send({ ilcontoTest: 'run', tabId: page.id, adapter: { kind: 'bundled', id: 'test.page-trackers' } });
      assert.ok(report.notice);
      assert.equal(await badge(page.id, '!'), '!');
      const popup = await world.browser.page('runner/popup.html');
      try {
        await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${page.id}, windowId: 0 }).then(() => true)`);
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-notice').hidden"), false);
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-notice-text').textContent"), report.notice.text);
        assert.match(await world.browser.evaluate(popup, "document.getElementById('be-notice-hosts').textContent"), /tracker\.example: GET at \d\d:\d\d:\d\d/);
        await world.browser.evaluate(popup, 'IlContoPopup.seen().then(() => true)');
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-notice').hidden"), true);
        assert.equal(await badge(page.id, ''), '');
      } finally {
        await world.browser.closeTab(popup);
        await world.browser.closeTab(page.tab);
      }
    });
  });
}
