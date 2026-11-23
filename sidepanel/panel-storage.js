// Side panel persistence: last-export dates and the timeframe choice, in
// SPDX-License-Identifier: AGPL-3.0-or-later
// chrome.storage.local (stays on this machine). Uses the callback API so the
// same code runs on Chrome MV3 and Firefox MV2.
'use strict';

(function () {
  const area = () => chrome.storage.local;
  const get = (keys) => new Promise((resolve) => area().get(keys, (v) => resolve(v || {})));
  const set = (items) => new Promise((resolve) => area().set(items, () => resolve()));
  const keyOf = (acct) => acct.exportKey || acct.id;
  const lastKey = (bankId, exportKey) => `lastExport:${bankId}:${exportKey}`;

  globalThis.PanelStorage = {
    // { [exportKey]: { date, at } } for the given accounts.
    async loadStored(bankId, accounts) {
      const keys = accounts.map(a => lastKey(bankId, keyOf(a)));
      const raw = await get(keys);
      const out = {};
      for (const a of accounts) {
        const v = raw[lastKey(bankId, keyOf(a))];
        if (v && v.date) out[keyOf(a)] = v;
      }
      return out;
    },

    async saveStored(bankId, updates) {
      const items = {};
      for (const [k, v] of Object.entries(updates || {})) items[lastKey(bankId, k)] = v;
      if (Object.keys(items).length) await set(items);
    },

    async loadChoice(bankId) {
      const raw = await get([`timeframe:${bankId}`]);
      return raw[`timeframe:${bankId}`] || null;
    },

    async saveChoice(bankId, choice) {
      await set({ [`timeframe:${bankId}`]: choice });
    },

    // Every stored item (the bank directory summarises lastExport keys).
    async loadAll() {
      return get(null);
    },

    // 'system' | 'light' | 'dark'
    async loadTheme() {
      const raw = await get(['theme']);
      return ['light', 'dark'].includes(raw.theme) ? raw.theme : 'system';
    },

    async saveTheme(theme) {
      await set({ theme });
    },

    // An export that found nothing new has nothing to download: the
    // complete accounts were still checked up to today.
    async afterCheck(ctx) {
      return this.afterDownload({ success: true }, ctx);
    },

    // Called with the download-csv response. Only a successful download
    // advances last-export dates, and only for complete accounts.
    async afterDownload(resp, ctx) {
      if (!resp || resp.error || resp.success !== true) return {};
      const updates = Timeframe.nextStored(ctx.accounts, ctx.choice, ctx.ranges, ctx.status, ctx.stored, ctx.today);
      await this.saveStored(ctx.bankId, updates);
      return updates;
    },
  };
})();
