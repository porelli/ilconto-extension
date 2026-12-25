// Il Conto extension: the banner on a sign-in tab of Export all's (ADR-1351).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Injected by the background into the top frame (the content scripts'
// isolated world) of the tab where a source waits for the person to sign in.
// It shows the background's words ("Waiting for you to sign in to <name>
// (2 of 6) ...") in a strip at the top of the page, with "Skip this one" and
// "Stop" (and "Run again" first while it waits on a step-up, the site asking
// for a code in a dialog that loads no page; or "Open <page>" first while it
// waits for a page of the site its adapter named to load in the tab), in a
// closed shadow root the page can't read into. It reads nothing
// of the page and sends nothing of it: the background hears only which
// button the person pressed (a real click: `isTrusted`, so the page can't
// press them), and knows the tab from the message's sender. The background
// shows it again on each page the tab loads, and hides it once the source
// stops waiting. A run in the person's own tab (an adapter that runs there,
// runner/runs.js) shows it too, with its words only and no button, while
// the run goes on; while its captured headers are late, with the seconds
// left in the wait (`countdown`), told again in place every second (not
// read out each time: only the words around it are the strip's status).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (!root.__ilcontoSignIn) root.__ilcontoSignIn = api.install(root);
})(globalThis, () => {
  'use strict';

  /** The attribute naming the banner's host element (tests, and the e2e). */
  const HOST = 'data-ilconto-sign-in';

  const STYLE = `
    :host { all: initial; position: fixed; inset: 0 0 auto 0; z-index: 2147483647; }
    .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 10px 16px;
      background: #1d3557; color: #fff; font: 15px/1.4 system-ui, sans-serif; box-shadow: 0 2px 6px rgba(0,0,0,.3); }
    .label { font-weight: 600; }
    .text { flex: 1 1 20em; }
    .countdown { font-weight: 600; font-variant-numeric: tabular-nums; }
    button { font: inherit; min-height: 32px; padding: 4px 12px; border-radius: 4px; border: 1px solid #fff;
      background: #fff; color: #1d3557; cursor: pointer; }
    button.quiet { background: transparent; color: #fff; }
    button:focus-visible { outline: 3px solid #ffd166; outline-offset: 2px; }
  `;

  /** The banner in `root` (a content script's global). */
  function install(root) {
    const api = root.browser || root.chrome;
    const doc = root.document;
    let host = null;
    // What it shows now: its words but the countdown, and the countdown's own node.
    let shown = null;
    let countdown = null;

    function hide() {
      if (host !== null) host.remove();
      host = null;
      shown = null;
      countdown = null;
    }

    function button(text, what, label, quiet) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = text;
      if (label) b.setAttribute('aria-label', label);
      if (quiet) b.className = 'quiet';
      b.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        hide();
        Promise.resolve().then(() => api.runtime.sendMessage({ ilcontoSignIn: what })).catch(() => {});
      });
      return b;
    }

    /**
     * Shows `words` ({lang, label, text, retry, open, skip, stop, stop_label,
     * countdown}; without skip, no button; `retry`, a step-up's "Run again",
     * or `open`, a page's "Open <page>", first), in place of what it showed; the same words
     * with another countdown only change the countdown.
     */
    function show(words) {
      const same = JSON.stringify([words.lang, words.label, words.text, words.retry, words.open, words.skip, words.stop, words.stop_label]);
      if (host !== null && same === shown && countdown !== null && words.countdown !== undefined) {
        countdown.textContent = String(words.countdown);
        return null;
      }
      hide();
      host = doc.createElement('div');
      host.setAttribute(HOST, '');
      const shadow = host.attachShadow({ mode: 'closed' });
      const style = doc.createElement('style');
      style.textContent = STYLE;
      const bar = doc.createElement('div');
      bar.className = 'bar';
      bar.setAttribute('role', 'status');
      bar.setAttribute('lang', String(words.lang));
      const label = doc.createElement('span');
      label.className = 'label';
      label.textContent = String(words.label);
      const text = doc.createElement('span');
      text.className = 'text';
      text.textContent = String(words.text);
      bar.append(label, text);
      if (words.countdown !== undefined) {
        countdown = doc.createElement('span');
        countdown.className = 'countdown';
        countdown.setAttribute('aria-live', 'off');
        countdown.textContent = String(words.countdown);
        bar.append(countdown);
      }
      // A run in the person's own tab only says so: no button.
      if (words.skip !== undefined) {
        if (words.retry !== undefined) bar.append(button(String(words.retry), 'retry', null, false));
        else if (words.open !== undefined) bar.append(button(String(words.open), 'open', null, false));
        bar.append(button(String(words.skip), 'skip', null, words.retry !== undefined || words.open !== undefined), button(String(words.stop), 'stop', String(words.stop_label), true));
      }
      shadow.append(style, bar);
      doc.documentElement.append(host);
      shown = same;
      return shadow;
    }

    api.runtime.onMessage.addListener((message, sender) => {
      if (!message || sender.id !== api.runtime.id) return undefined;
      if (message.ilcontoSignIn === 'show') show(message);
      if (message.ilcontoSignIn === 'hide') hide();
      return undefined;
    });
    return { show, hide, get host() { return host; } };
  }

  return { HOST, install };
});
