// Export timeframe logic for the side panel (pure, no DOM).
// SPDX-License-Identifier: AGPL-3.0-or-later
// Ranges are { from: 'YYYY-MM-DD'|null, to: 'YYYY-MM-DD'|null }, inclusive,
// keyed by the panel's account id. Stored last-export dates are keyed by the
// account's exportKey (falls back to id).
'use strict';

(function () {
  const OVERLAP_DAYS = 7;

  const keyOf = (acct) => acct.exportKey || acct.id;
  const full = () => ({ from: null, to: null });
  const addDays = (ymd, n) => {
    const d = new Date(ymd + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  globalThis.Timeframe = {
    OVERLAP_DAYS,

    // choice: 'since' | 'full' | 'custom'; stored: { [exportKey]: { date } };
    // custom: { from, to } from the date inputs.
    computeRanges(accounts, choice, stored, today, custom) {
      const ranges = {};
      for (const acct of accounts) {
        if (choice === 'custom') {
          ranges[acct.id] = { from: (custom && custom.from) || null, to: (custom && custom.to) || null };
        } else if (choice === 'since' && stored && stored[keyOf(acct)] && stored[keyOf(acct)].date) {
          // Overlap so late-posting rows are caught; IlConto drops duplicates.
          ranges[acct.id] = { from: addDays(stored[keyOf(acct)].date, -OVERLAP_DAYS), to: null };
        } else {
          ranges[acct.id] = full();
        }
      }
      return ranges;
    },

    // Last-export dates to write after a successful download. Only complete
    // accounts; never backwards; a custom export only if it leaves no gap
    // behind the stored date. Full history always sets it.
    nextStored(accounts, choice, ranges, status, stored, today) {
      const updates = {};
      const at = new Date().toISOString();
      for (const acct of accounts) {
        if (!status || status[acct.id] !== 'complete') continue;
        const range = (ranges && ranges[acct.id]) || full();
        const existing = stored && stored[keyOf(acct)];
        // never a future date: rows after today haven't been exported yet
        const date = range.to && range.to < today ? range.to : today;
        // a first custom export that starts later than the account's history
        // would hide everything before it from "since last export"
        if (choice === 'custom' && range.from && !(existing && existing.date)) continue;
        if (choice !== 'full' && existing && existing.date) {
          if (date <= existing.date) continue;
          if (choice === 'custom' && range.from && range.from > existing.date) continue;
        }
        updates[keyOf(acct)] = { date, at };
      }
      return updates;
    },

    filenameSuffix(ranges, today) {
      const list = Object.values(ranges || {});
      if (!list.length || list.every(r => !r.from && !r.to)) return today;
      const from = list.some(r => !r.from) ? 'start' : list.map(r => r.from).sort()[0];
      const to = list.some(r => !r.to) ? today : list.map(r => r.to).sort().slice(-1)[0];
      return `${from}_to_${to}`;
    },
  };
})();
