// Side panel theme. Loaded in <head> before the stylesheet so the cached
// SPDX-License-Identifier: AGPL-3.0-or-later
// choice is applied before first paint (extension CSP forbids inline
// scripts). chrome.storage.local `theme` stays the source of truth; this
// page's localStorage only caches it for the synchronous first paint.
'use strict';

(function () {
  const KEY = 'be-theme';
  const CHOICES = ['system', 'light', 'dark'];

  // choice: 'system' | 'light' | 'dark' → the palette to show.
  function resolveTheme(choice, prefersDark) {
    if (choice === 'light' || choice === 'dark') return choice;
    return prefersDark ? 'dark' : 'light';
  }

  function prefersDark() {
    try { return !!(globalThis.matchMedia && globalThis.matchMedia('(prefers-color-scheme: dark)').matches); } catch (e) { return false; }
  }

  function apply(choice) {
    document.documentElement.dataset.theme = resolveTheme(choice, prefersDark());
  }

  function readCache() {
    try {
      const v = localStorage.getItem(KEY);
      return CHOICES.includes(v) ? v : 'system';
    } catch (e) { return 'system'; }
  }

  function writeCache(choice) {
    try { localStorage.setItem(KEY, choice); } catch (e) { /* storage unavailable */ }
  }

  // Calls fn when the OS light/dark setting changes.
  function onSystemChange(fn) {
    if (!globalThis.matchMedia) return;
    const mq = globalThis.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', fn);
    else if (mq.addListener) mq.addListener(fn);
  }

  globalThis.PanelTheme = { resolveTheme, prefersDark, apply, readCache, writeCache, onSystemChange };

  try { apply(readCache()); } catch (e) { /* the panel applies it again once loaded */ }
})();
