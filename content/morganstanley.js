// Content script — Morgan Stanley at Work (Shareworks / StockPlan Connect)
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on atwork.morganstanley.com. The app's GraphQL, sw-ptpapi and
// REST APIs each use their own token; the background keeps the headers of the
// app's own requests (get-ms-auth). Output: the investment CSV (RSU releases
// as transfer_in at FMV, any shares sold for tax as sell + cash_withdrawal, a
// holdings snapshot) plus a grants file with one released tranche per
// release. Nothing here writes to Morgan Stanley.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const INSTITUTION = 'Morgan Stanley at Work';
  const SESSION_ERROR = 'Morgan Stanley: not logged in or session expired. Reload Morgan Stanley at Work, log in, then try again.';
  const AUTH_ERROR = 'Morgan Stanley: open the Morgan Stanley at Work dashboard (or reload it) so the extension can join the session, then try again.';
  const isFatal = (e) => e && (e.message === SESSION_ERROR || e.message === AUTH_ERROR);
  const RELEASES_QUERY = 'query ($pageIndex: Int!) { transactions(options: {index: $pageIndex}) { completed { txApiType referenceNumber transactionDate ... on ReleaseTransaction { quantity symbol bsotPK releaseType bsotMethod status awardTypeOrPlanNames } } page { nextIndex } } }';

  const day = (s) => String(s || '').slice(0, 10);
  const num = (v) => Number(String(v == null ? '' : (v.amount != null ? v.amount : v)).replace(/[$,\s]/g, '')) || 0;
  const cents = (n) => Math.round(n * 100);
  const money = (n) => (cents(n) / 100).toFixed(2);
  const units = (n) => Number(n).toFixed(4);
  const last4 = (s) => String(s || '').replace(/\D/g, '').slice(-4);

  BE.registerBank('morganstanley', {
    name: 'Morgan Stanley at Work',
    csvFormat: 'investment',

    getHint() {
      return 'RSU releases and holdings export as an investment CSV (USD), plus a grants file of vesting tranches.';
    },

    detectCurrentAccount() {
      return null;
    },

    getAuth() {
      return new Promise((resolve) => chrome.runtime.sendMessage({ action: 'get-ms-auth' }, (r) => resolve(r || null)));
    },

    async api(kind, path, opts = {}) {
      const auth = await this.getAuth();
      if (!auth || !auth[kind]) throw new Error(AUTH_ERROR);
      const resp = await BE.pageFetch(path, {
        method: opts.method || 'GET',
        credentials: 'include',
        headers: { ...auth[kind], accept: 'application/json', ...(opts.body ? { 'content-type': 'application/json' } : {}) },
        body: opts.body,
      });
      if (resp.status === 401 || resp.status === 403) throw new Error(SESSION_ERROR);
      const text = await resp.text();
      if (!resp.ok) throw new Error(`Morgan Stanley ${path.split('?')[0]} failed (HTTP ${resp.status})`);
      try { return JSON.parse(text); } catch (e) { throw new Error(SESSION_ERROR); }
    },

    async fetchAccounts(log) {
      log('Fetching Morgan Stanley at Work accounts...');
      const data = await this.api('sw', '/sw-ptpapi/v1/linkedAccount/portfolio');
      return ((data && data.accounts) || []).map(a => ({
        id: String(a.accountPK),
        exportKey: String(a.accountPK),
        type: 'Stock plan',
        name: `${INSTITUTION} ${a.companyName || ''} …${last4(a.formattedAccountNumber)}`.replace(/\s+/g, ' '),
        currency: 'USD',
      }));
    },

    async releases(setProgress) {
      const out = [];
      for (let index = 0, pages = 0; index !== null && index !== undefined && pages < 50; pages++) {
        setProgress(`Morgan Stanley: releases (page ${pages + 1})`);
        const data = await this.api('graphql', '/graphql', { method: 'POST', body: JSON.stringify({ query: RELEASES_QUERY, variables: { pageIndex: index } }) });
        const t = data && data.data && data.data.transactions;
        if (!t) throw new Error('unexpected GraphQL response (the extension needs updating)');
        out.push(...(t.completed || []));
        index = t.page ? t.page.nextIndex : null;
      }
      return out;
    },

    async fetchAccount(acct, range, log, setProgress) {
      let partial = false;
      const base = { account_id: acct.id, institution_name: INSTITUTION, registered_type: 'none', isin: '', withholding: '', balance: '', currency: 'USD', tranche_id: '' };
      const rows = [], grantRows = [];
      const all = await this.releases(setProgress);
      const releases = all.filter(x => x.bsotPK);
      for (const x of all) if (!x.bsotPK) { log(`Morgan Stanley: ${acct.name}: unknown transaction "${x.txApiType}" left out; check it in Il Conto`); partial = true; }
      const grantInfo = new Map();
      let net = 0, symbol = 'AMZN', name = '';
      for (const [i, x] of releases.entries()) {
        setProgress(`Morgan Stanley: release ${i + 1}/${releases.length}`);
        const d = await this.api('sw', `/sw-ptpapi/v1/bsots/${encodeURIComponent(x.bsotPK)}`);
        const date = day(x.transactionDate);
        const qty = num(x.quantity);
        const fmv = num(d.fmv);
        const g = (d.grants && d.grants[0]) || {};
        const grantNo = String(g.grantNumber || '');
        const tranche = `${grantNo}_${date}`;
        symbol = x.symbol || symbol;
        name = d.symbolDescription || name || symbol;
        if (!fmv) { log(`Morgan Stanley: ${acct.name}: release ${date} has no FMV`); partial = true; }
        const id = `ms_${acct.id}_${x.referenceNumber}`;
        rows.push({ ...base, canonical_id: id, date: BE.normalizeDate(date), activity_type: 'transfer_in', security_name: name, symbol,
          quantity: units(qty), price: fmv.toFixed(4), amount: money(qty * fmv), fee: '', memo: `RSU vest, grant ${grantNo}`, tranche_id: tranche });
        net += qty;
        // shares sold at vest to cover tax
        const sold = (d.summary && d.summary.summarySold) || {};
        const soldQty = ((d.summary && d.summary.fillAmounts) || []).filter(f => /SOLD/i.test(f.fillType)).reduce((t, f) => t + num(f.quantity), 0);
        const gross = num(sold.grossProceeds), fees = num(sold.fees), taxes = num(sold.taxes);
        if (gross > 0 && soldQty > 0) {
          rows.push({ ...base, canonical_id: `${id}_sell`, date: BE.normalizeDate(date), activity_type: 'sell', security_name: name, symbol,
            quantity: units(soldQty), price: (gross / soldQty).toFixed(4), fee: money(fees), amount: money(gross - fees), memo: 'sold at vest to cover tax' });
          net -= soldQty;
        }
        if (taxes > 0) {
          rows.push({ ...base, canonical_id: `${id}_tax`, date: BE.normalizeDate(date), activity_type: 'cash_withdrawal', security_name: '', symbol: '',
            quantity: '', price: '', fee: '', amount: money(-taxes), memo: 'tax withheld at vest' });
        }
        grantInfo.set(tranche, { grantNo, grantDate: day(g.grantDate), grantFmv: g.marketPriceAtTimeOfGrant ? num(g.marketPriceAtTimeOfGrant) : null, date, qty, name, symbol });
      }

      // holdings snapshot (the export reaches today) and the units check
      const today = BE.localToday();
      if (!(range.to && range.to < today)) {
        const pf = await this.api('rest', '/rest/participant/v2/portfolio/summary');
        const data = (pf && pf.data) || {};
        const held = (data.portfolioData || []).filter(p => !p.cashFund).reduce((t, p) => t + num(p.availableQuantity) + num(p.inProgressQuantity), 0);
        const price = num(data.companyStockPrice || data.valuedAtPrice);
        rows.push({ ...base, canonical_id: '', date: BE.normalizeDate(today), activity_type: 'holding', security_name: name || symbol, symbol,
          quantity: units(held), price: price.toFixed(4), amount: money(held * price), fee: '', memo: '' });
        if (Math.abs(held - net) > 0.0001) {
          log(`Morgan Stanley: ${acct.name}: units held don't match the releases (and sales); some history may be missing`);
          partial = true;
        }
      }

      // grants file: one released tranche per release
      const grants = await this.api('rest', '/rest/participant/v2/grants');
      const meta = new Map(((grants && grants.data) || []).map(g => [String(g.grantNumber), g]));
      for (const [tranche, t] of grantInfo) {
        const g = meta.get(t.grantNo) || {};
        grantRows.push({
          _file: 'grants', grant_id: t.grantNo, tranche_id: tranche, account_id: acct.id, institution_name: INSTITUTION,
          plan_type: /option/i.test(g.awardName || '') ? 'option' : 'rsu', grant_date: t.grantDate || day(g.grantDate),
          security_name: t.name, symbol: t.symbol, isin: '', vest_date: t.date, units: String(t.qty), status: 'released',
          vested_units: String(t.qty), strike: '', currency: 'USD', grant_fmv: t.grantFmv == null ? '' : String(t.grantFmv),
          memo: g.expiredDate ? `expires ${day(g.expiredDate)}` : '',
        });
      }
      log(`Morgan Stanley: ${acct.name}: ${releases.length} releases, ${grantRows.length} tranches`);
      return { rows, grantRows, partial };
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let all = [];
      const status = {};
      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        let res;
        try {
          res = await this.fetchAccount(acct, range, log, setProgress);
        } catch (e) {
          if (isFatal(e)) throw e;
          log(`Morgan Stanley: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }
        status[acct.id] = res.partial ? 'partial' : 'complete';
        // the range trims activity; the grants file is always the whole picture
        all = all.concat(BE.filterRange(res.rows, { [acct.id]: range }), res.grantRows);
      }
      const inv = all.filter(r => r._file !== 'grants').sort((a, b) => a.date.localeCompare(b.date));
      return { records: inv.concat(all.filter(r => r._file === 'grants')), status };
    },
  });
})();
