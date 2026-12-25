// The banner on a sign-in tab of Export all's (runner/sign-in-banner.js,
// ADR-1351), in a page of linkedom's (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseHTML } from 'linkedom';

import { event, inBrowser, load } from './helpers/runner.mjs';

const banner = load('runner/sign-in-banner.js');

const WORDS = { lang: 'en', label: 'Il Conto: Export all', text: 'Waiting for you to sign in to Example Bank (1 of 3).', skip: 'Skip this one', stop: 'Stop', stop_label: 'Stop Export all' };

/** A page's content-script world: its document, and the extension's messages both ways. */
function world() {
  const { document } = parseHTML('<!doctype html><html><body><p id="page">The bank\'s sign-in</p></body></html>');
  // The shadow root is closed: kept here only so the test can look inside it.
  const shadows = new Map();
  const attach = document.createElement('div').constructor.prototype.attachShadow;
  const proto = document.createElement('div').constructor.prototype;
  proto.attachShadow = function (init) {
    const shadow = attach.call(this, init);
    shadows.set(this, shadow);
    return shadow;
  };
  const sent = [];
  const onMessage = event();
  const root = { document, chrome: { runtime: { id: 'ext', onMessage, sendMessage: async (m) => sent.push(m) } } };
  const say = (message, sender = { id: 'ext' }) => onMessage.listeners.forEach((fn) => fn(message, sender));
  const host = () => document.querySelector(`[${banner.HOST}]`);
  const inside = () => shadows.get(host());
  const click = (b, isTrusted = true) => {
    const e = new document.defaultView.Event('click');
    Object.defineProperty(e, 'isTrusted', { value: isTrusted });
    b.dispatchEvent(e);
  };
  return { root, document, sent, say, host, inside, click, restore: () => { proto.attachShadow = attach; } };
}

test('the sign-in banner: shown with its words in a closed shadow root, again in place, hidden; only a real click is heard, and only the extension is listened to', async () => {
  const w = world();
  try {
    const shown = banner.install(w.root);
    w.say({ ilcontoSignIn: 'show', ...WORDS });
    assert.ok(w.host());
    assert.equal(w.host().shadowRoot, null, 'the page cannot read into it');
    const bar = w.inside().querySelector('.bar');
    assert.deepEqual([bar.getAttribute('role'), bar.getAttribute('lang'), bar.textContent], ['status', 'en', `${WORDS.label}${WORDS.text}${WORDS.skip}${WORDS.stop}`]);
    const [skip, stop] = w.inside().querySelectorAll('button');
    assert.deepEqual([skip.getAttribute('aria-label'), stop.getAttribute('aria-label'), stop.className], [null, 'Stop Export all', 'quiet']);
    // Shown again: one banner, the new words.
    w.say({ ilcontoSignIn: 'show', ...WORDS, text: 'Waiting (2 of 3).' });
    assert.equal(w.document.querySelectorAll(`[${banner.HOST}]`).length, 1);
    assert.match(w.inside().querySelector('.text').textContent, /2 of 3/);
    // The page's own click (not the person's) is not heard.
    w.click(w.inside().querySelector('button'), false);
    assert.deepEqual(w.sent, []);
    // Not the extension's message: not listened to; an unknown one: nothing.
    w.say({ ilcontoSignIn: 'hide' }, { id: 'another' });
    w.say({ ilcontoSignIn: 'other' });
    w.say(null);
    assert.ok(w.host());
    // The person's Skip: heard, and the banner goes.
    w.click(w.inside().querySelector('button'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(w.sent, [{ ilcontoSignIn: 'skip' }]);
    assert.equal(w.host(), null);
    assert.equal(shown.host, null);
    // Stop; then hidden by the background, and hidden again: nothing to hide.
    w.say({ ilcontoSignIn: 'show', ...WORDS });
    w.click(w.inside().querySelectorAll('button')[1]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(w.sent.at(-1), { ilcontoSignIn: 'stop' });
    w.say({ ilcontoSignIn: 'show', ...WORDS });
    w.say({ ilcontoSignIn: 'hide' });
    w.say({ ilcontoSignIn: 'hide' });
    assert.equal(w.host(), null);
    // The background gone (the extension reloaded): the click still hides it.
    w.root.chrome.runtime.sendMessage = async () => { throw new Error('Extension context invalidated.'); };
    w.say({ ilcontoSignIn: 'show', ...WORDS });
    w.click(w.inside().querySelector('button'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(w.host(), null);
    assert.equal(w.document.getElementById('page').textContent, "The bank's sign-in", 'the page as it was');
    // A step-up's wait: Run again first (the site's dialog loads no page), Skip quiet beside it.
    w.say({ ilcontoSignIn: 'show', ...WORDS, retry: 'Run again' });
    const [retry, skipQuiet] = w.inside().querySelectorAll('button');
    assert.deepEqual([retry.textContent, retry.className, skipQuiet.className], ['Run again', '', 'quiet']);
    w.root.chrome.runtime.sendMessage = async (m) => w.sent.push(m);
    w.click(retry);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(w.sent.at(-1), { ilcontoSignIn: 'retry' });
    assert.equal(w.host(), null);
    // A page's wait: "Open <page>" first (its press loads the page its adapter named), Skip quiet beside it.
    w.say({ ilcontoSignIn: 'show', ...WORDS, open: 'Open Transaction History' });
    const [open, skipBeside] = w.inside().querySelectorAll('button');
    assert.deepEqual([open.textContent, open.className, skipBeside.className], ['Open Transaction History', '', 'quiet']);
    w.click(open);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(w.sent.at(-1), { ilcontoSignIn: 'open' });
    assert.equal(w.host(), null);
    // A run in the person's own tab: its words only, no button.
    w.say({ ilcontoSignIn: 'show', lang: 'en', label: 'Il Conto', text: 'Il Conto is reading Example Bank in this tab.' });
    assert.deepEqual([w.inside().querySelectorAll('button').length, w.inside().querySelector('.bar').textContent], [0, 'Il ContoIl Conto is reading Example Bank in this tab.']);
    w.say({ ilcontoSignIn: 'hide' });
    // Its captured headers late: the seconds left, told again in place (the same strip, not read out each time).
    const LATE = { lang: 'en', label: 'Il Conto', text: 'Open any account in this tab now.' };
    w.say({ ilcontoSignIn: 'show', ...LATE, countdown: '57 seconds left' });
    const strip = w.host();
    const count = w.inside().querySelector('.countdown');
    assert.deepEqual([count.textContent, count.getAttribute('aria-live'), w.inside().querySelector('.bar').textContent], ['57 seconds left', 'off', 'Il ContoOpen any account in this tab now.57 seconds left']);
    w.say({ ilcontoSignIn: 'show', ...LATE, countdown: '56 seconds left' });
    assert.equal(w.host(), strip, 'the same strip');
    assert.equal(w.inside().querySelector('.countdown'), count);
    assert.equal(count.textContent, '56 seconds left');
    // Other words: a strip of its own, with no countdown when none is given.
    w.say({ ilcontoSignIn: 'show', lang: 'en', label: 'Il Conto', text: 'Il Conto is reading Example Bank in this tab.' });
    assert.notEqual(w.host(), strip);
    assert.equal(w.inside().querySelector('.countdown'), null);
    // The same words without a countdown are shown again whole.
    const again = w.host();
    w.say({ ilcontoSignIn: 'show', lang: 'en', label: 'Il Conto', text: 'Il Conto is reading Example Bank in this tab.' });
    assert.notEqual(w.host(), again);
    w.say({ ilcontoSignIn: 'hide' });
  } finally {
    w.restore();
  }
});

test('the sign-in banner in the page: installed once, in Firefox through `browser`', () => {
  const w = world();
  try {
    const ctx = inBrowser(['runner/sign-in-banner.js'], { document: w.document, browser: w.root.chrome });
    const first = ctx.__ilcontoSignIn;
    assert.equal(typeof first.show, 'function');
    inBrowser(['runner/sign-in-banner.js'], ctx);
    assert.equal(ctx.__ilcontoSignIn, first);
  } finally {
    w.restore();
  }
});
