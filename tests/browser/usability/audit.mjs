// SPDX-License-Identifier: AGPL-3.0-or-later
// The usability harness's audit of one extension page as it is shown
// (docs/usability/2026-11-29-extension-usability-assessment.md): axe-core
// (WCAG 2.0 to 2.2 A and AA, and best practice), interactive targets under
// 24 px (WCAG 2.5.8, text links inside a sentence excepted), focus that
// can't be seen over a run of Tab presses (WCAG 2.4.7), sideways scrolling
// at the page's width (WCAG 1.4.10), controls without an accessible name,
// and a screenshot. Measured, never asserted: no test suite runs it.

import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

/** What the page shows that can be pressed, too small (WCAG 2.5.8), or nameless. */
const TARGETS = `(() => {
  const sel = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [role=button]';
  const seen = (n) => n.checkVisibility && n.checkVisibility({ visibilityProperty: true });
  const inText = (n) => n.tagName === 'A' && getComputedStyle(n).display === 'inline' && /\\S/.test((n.parentElement.textContent || '').replace(n.textContent, ''));
  const label = (n) => n.id + (n.className ? '.' + String(n.className).split(' ')[0] : '') + ' ' + (n.getAttribute('aria-label') || n.textContent || n.value || '').trim().slice(0, 40);
  const small = [];
  for (const n of document.querySelectorAll(sel)) {
    if (!seen(n) || inText(n)) continue;
    const r = n.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) small.push({ what: n.tagName.toLowerCase() + '#' + label(n), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 });
  }
  const page = document.scrollingElement;
  return { small, sideways: Math.max(0, page.scrollWidth - page.clientWidth), height: page.scrollHeight };
})()`;

/**
 * The focused element, and whether its focus shows (an outline or a ring); null when
 * the focus is on no control of the page, or not in the page at all (it went on to the
 * browser's own controls: Firefox under BiDi then moves activeElement on a Tab without
 * focusing the page again, so nothing there could show a focus).
 */
const FOCUSED = `(() => {
  const n = document.activeElement;
  if (!n || n === document.body || !document.hasFocus()) return null;
  const s = getComputedStyle(n);
  const ring = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (s.boxShadow && s.boxShadow !== 'none');
  const name = (n.getAttribute('aria-label') || n.textContent || n.value || n.id || '').trim().slice(0, 40);
  // The page's last control in its order (none with a positive tabindex here): the walk stops on it.
  const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
  const tabbable = [...document.querySelectorAll(sel)].filter((x) => x.checkVisibility && x.checkVisibility({ visibilityProperty: true }) && x.tabIndex >= 0);
  return { what: n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + ' ' + name, visible: Boolean(ring), last: tabbable.at(-1) === n };
})()`;

/**
 * Audits `page` (a tab of `browser`) at `width` x `height`, in `theme`,
 * saving its screenshot as `<dir>/<name>.png`; `tabs` Tab presses (0 for
 * none). Answers what it found.
 */
export async function audit(browser, page, { name, dir, width, height, theme = 'light', tabs = 25 }) {
  // In front first: one audit after another's walk.
  await browser.front(page);
  await browser.viewport(page, width, height);
  await browser.evaluate(page, `(() => { document.documentElement.dataset.theme = ${JSON.stringify(theme)}; return true; })()`);
  // Past the theme's transitions (a colour read mid-way fails contrast that doesn't).
  await new Promise((r) => setTimeout(r, 700));
  const shot = `${name}.png`;
  // The whole page in the picture: the side panel scrolls inside its body, so the viewport is made as tall as it, then put back.
  const tall = await browser.evaluate(page, "(() => { const b = document.querySelector('.be-body'); const h = document.querySelector('.be-header'); const f = document.querySelector('.be-build'); return Math.ceil((b ? b.scrollHeight : 0) + (h ? h.offsetHeight : 0) + (f ? f.offsetHeight : 0) + 8); })()");
  if (tall > height) await browser.viewport(page, width, Math.min(tall, 6000));
  await browser.screenshot(page, `${dir}/${shot}`);
  if (tall > height) await browser.viewport(page, width, height);
  const axe = await browser.evaluate(page, `(async () => {
    if (!globalThis.axe) (0, eval)(${JSON.stringify(AXE)});
    const r = await axe.run(document, { runOnly: { type: 'tag', values: ${JSON.stringify(TAGS)} }, resultTypes: ['violations'] });
    return JSON.stringify(r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, wcag: v.tags.filter((t) => /^wcag\\d/.test(t)), nodes: v.nodes.slice(0, 6).map((n) => n.target.join(' ') + ': ' + (n.failureSummary || '').split('\\n').slice(1, 2).join(' ').trim().slice(0, 160)) , count: v.nodes.length })));
  })()`).then((t) => JSON.parse(t));
  const targets = await browser.evaluate(page, TARGETS);
  const unseen = [];
  let reached = 0;
  if (tabs > 0) {
    await browser.front(page);
    // From the page's top: a blur() alone leaves the next Tab where the focus was (a click
    // part way down), and a walk that wrapped round through the browser's controls found
    // Firefox's page unfocused (FOCUSED). The body focused for a moment is the start.
    await browser.evaluate(page, `(() => {
      document.activeElement && document.activeElement.blur && document.activeElement.blur();
      const b = document.body;
      const had = b.getAttribute('tabindex');
      b.setAttribute('tabindex', '-1');
      b.focus({ preventScroll: true });
      if (had === null) b.removeAttribute('tabindex'); else b.setAttribute('tabindex', had);
      window.scrollTo(0, 0);
      return true;
    })()`);
    const first = new Set();
    for (let i = 0; i < tabs; i += 1) {
      await browser.press(page, 'Tab');
      const f = await browser.evaluate(page, FOCUSED);
      // Past the page's last control: every one was reached once.
      if (f === null && reached > 0) break;
      if (f === null) continue;
      if (first.has(f.what)) break;
      first.add(f.what);
      reached += 1;
      if (!f.visible) unseen.push(f.what);
      // Never past it: Firefox under BiDi may stop answering for a page whose focus went on to the browser's own controls.
      if (f.last) break;
    }
  }
  return { name, width, height, theme, shot, axe, small: targets.small, sideways: targets.sideways, pageHeight: targets.height, focusReached: reached, focusUnseen: unseen };
}
