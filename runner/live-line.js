// Il Conto extension: a running source's live line (the in-flight progress
// fix, kept by the redesign of 2026-12-19), one wording for the sources
// page's pinned bar, the side panel's screen of a source and the popup.
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What it reads now (its adapter's message, else its step) and from which
// day, how many rows it read so far and for how long, and, said once in the
// screen's status region, that it waits for the person in its tab (its
// adapter said so: a sign-in, a check the site shows, or something else) or
// that nothing new came of it for a minute. A run in the person's own tab
// (an adapter's `run_in: own_tab`, ADR-1002 decisions 32 to 38) says so too:
// that tab must stay open, on its site, until the run ends.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoLiveLine = api;
})(globalThis, () => {
  'use strict';

  /** How long a running source goes without news (progress, or rows read) before its line says it may need the person in its tab. */
  const QUIET_MS = 60_000;
  /** What the line says of a run whose adapter waits for the person in its tab (its progress's `needs_you`), by its words' key. */
  const NEEDS = { sign_in: 'screen_needs_sign_in', check: 'screen_needs_check', you: 'screen_needs_you' };
  /**
   * Where the background says an export started or ended (`{ started_at,
   * running }`, in the session's storage, runner/export-all.js's CHANGED):
   * a page that isn't following an export follows it from then on.
   */
  const EXPORT_KEY = 'ilconto.export';
  /** What it says of a run in the person's own tab. */
  const OWN_TAB = 'screen_own_tab';

  /** What running source `reading` reads now (its adapter's message, else its step), from which day: the words (`t`) and their key. */
  function stepText(reading, t) {
    const { step } = reading;
    if (reading.sending === true) return [t('pinned_now', { what: t('pinned_step_sending') }), 'pinned_now'];
    let what;
    if (step === null || (step.message === null && step.total === null)) what = t('pinned_step_starting');
    else if (step.message !== null) what = step.message;
    else what = step.done < step.total ? t('pinned_step', { n: step.done + 1, total: step.total }) : t('pinned_step_finishing');
    const key = reading.since ? 'pinned_now_since' : 'pinned_now';
    return [t(key, { what, since: reading.since }), key];
  }

  /** How long source `r` has been running at `now` (ms), in words `t`. */
  function elapsed(r, t, now) {
    const s = Math.max(0, Math.floor((now - Date.parse(r.started_at)) / 1000));
    return s < 60 ? t('pinned_for_seconds', { s }) : t('pinned_for_minutes', { m: Math.floor(s / 60), s: s % 60 });
  }

  /** The rows source `r` read so far and for how long ("41 rows read so far · running for 1 min 20 s"): not a status (it changes each second). */
  function readText(r, t, now) {
    const rows = r.reading ? r.reading.rows : 0;
    const read = rows > 0 ? t.plural('pinned_read', rows) : t('pinned_read_none');
    return `${read} · ${elapsed(r, t, now)}`;
  }

  /**
   * What a screen's one status region says of running source `r` at `now`:
   * what it reads now (`step`, the page's own wording, else `stepText`),
   * then that it waits for the person in its tab, or that nothing new came
   * of it for a minute (never while it sends what it read).
   */
  function nowText(r, t, now, step = (reading) => stepText(reading, t)) {
    const reading = r.reading || null;
    const [said] = reading ? step(reading) : [t('pinned_now', { what: t('pinned_step_starting') })];
    const needs = reading && reading.step && reading.step.needs_you ? reading.step.needs_you : null;
    let more = null;
    if (needs !== null) more = t(NEEDS[needs] || NEEDS.you);
    else if (reading && reading.sending !== true && now - Date.parse(reading.news_at) >= QUIET_MS) more = t('screen_quiet');
    return more === null ? said : `${said} ${more}`;
  }

  /** Whether running source `r` reads in the person's own tab (then that tab must stay open, on its site). */
  const inOwnTab = (r) => Boolean(r) && r.own_tab === true;

  /** The outputs a run's count of rows adds up (its accounts are not rows). */
  const ROWS = ['transactions', 'investments', 'balances', 'grants', 'receipts', 'claims'];

  /** The rows a run read, from its counts (none before it ended). */
  function rowsOf(counts) {
    if (!counts || Object.keys(counts).length === 0) return null;
    return ROWS.reduce((n, k) => n + (counts[k] || 0), 0);
  }

  /**
   * The shared progress model's input for export `state`: to Il Conto when
   * it sends there (its files, if saved too, counted on each line), else to
   * files; of one source when it was asked for one. Its lines say how each
   * source ended, in the sources page's, the panel's and the popup's words.
   */
  function progressInput(state) {
    const files = Boolean(state.destinations && state.destinations.files);
    return {
      destination: state.destinations && state.destinations.ilconto ? 'ilconto' : 'files',
      one: state.one === true,
      sources: state.results.map((r) => ({
        key: r.key,
        name: r.name,
        state: r.status,
        reason: r.reason || null,
        rows: rowsOf(r.counts),
        // Files only of a run that read (its data maybe not sent): one that didn't saved none.
        files: files && r.read === true ? r.files : null,
        // The rows Il Conto keeps until their account is mapped there: "Map them" on the line.
        unmapped: r.sent && r.sent.records ? r.sent.records.unmapped || 0 : null,
      })),
    };
  }

  return { QUIET_MS, EXPORT_KEY, NEEDS, OWN_TAB, ROWS, stepText, elapsed, readText, nowText, inOwnTab, rowsOf, progressInput };
});
