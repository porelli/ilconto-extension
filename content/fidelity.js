// Content script — Fidelity NetBenefits (worldwide stock plan services)
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on netbenefitsww.fidelity.com. Every call uses the page's own
// session cookies (BE.pageFetch); the client id is read from the page. The
// complete brokerage "Activity & orders" history is the source of truth; the
// RSU history only supplies each vest's FMV and tranche. Output: the
// investment CSV (vests, sells, tax, money-market dividends/reinvestments,
// cash, holdings) plus a grants file of vesting tranches. Nothing here writes.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const INSTITUTION = 'Fidelity';
  const SESSION_ERROR = 'Fidelity: not logged in or session expired. Reload NetBenefits, log in, then try again.';
  const CLIENT_ERROR = 'Fidelity: open the NetBenefits stock plan summary page so the extension can find your plan, then try again.';
  const isFatal = (e) => e && (e.message === SESSION_ERROR || e.message === CLIENT_ERROR);
  const HISTORY_START_YEAR = 2015;

  const day = (s) => String(s || '').slice(0, 10);
  const num = (v) => Number(String(v == null ? '' : v).replace(/[$,\s]/g, '')) || 0;
  const cents = (n) => Math.round(n * 100);
  const money = (n) => (cents(n) / 100).toFixed(2);
  const units = (n) => Math.abs(Number(n)).toFixed(4);
  const last4 = (s) => String(s || '').replace(/\D/g, '').slice(-4);
  const slug = (t) => String(t || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const ymd = (d) => d.toISOString().slice(0, 10);
  const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
  const dayGap = (a, b) => Math.abs(Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5;
  // RSU history dates are epoch seconds (or ms)
  const epochDay = (n) => (/^\d{9,13}$/.test(String(n)) ? ymd(new Date(Number(n) * (String(n).length <= 10 ? 1000 : 1))) : day(n));
  const symOf = (x) => (x.symbol && typeof x.symbol === 'object' ? (x.symbol.symbol || x.symbol.value || '') : (x.symbol || '')) || '';
  const MMF = /^(FYIXX|FDRXX|SPAXX|FZFXX|FDLXX)$/; // Fidelity money-market sweep funds

  // a grant's id in the grants file: the employer's grant number, else Fidelity's id
  const grantKey = (g) => String(g.employerGrantId || g.grantId || '');
  // the grant of RSU history vest m, as the grants file names it: the plan's grant holding its
  // distribution (of two, the one the history names), else the number in the history's own name
  function grantOfVest(m, grantList) {
    const own = (m.grant.match(/(R[A-Z]\d+)/) || [, m.grant])[1];
    const holding = grantList.filter(g => (g.distributions || []).some(t => String(t.distributionId) === m.tranche));
    if (holding.length === 1) return grantKey(holding[0]);
    const hit = holding.find(g => m.grant.includes(grantKey(g)));
    return hit ? grantKey(hit) : own;
  }

  BE.registerBank('fidelity', {
    name: 'Fidelity NetBenefits',
    csvFormat: 'investment',

    getHint() {
      return 'Stock plan activity and holdings export as an investment CSV (USD), plus a grants file with your future vestings.';
    },

    detectCurrentAccount() {
      return null;
    },

    clientId() {
      const html = (document.documentElement && document.documentElement.outerHTML) || '';
      const m = html.match(/[?&]client=(\d{6,})/) || html.match(/employer=(\d{6,})/);
      if (!m) throw new Error(CLIENT_ERROR);
      return m[1];
    },

    async json(path, opts = {}) {
      const resp = await BE.pageFetch(path, {
        method: opts.method || 'GET',
        credentials: 'include',
        headers: { accept: 'application/json', ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) },
        body: opts.body,
      });
      if (resp.status === 401 || resp.status === 403) throw new Error(SESSION_ERROR);
      const text = await resp.text();
      if (/^\s*</.test(text)) throw new Error(SESSION_ERROR);
      if (!resp.ok) throw new Error(`Fidelity ${path.split('?')[0]} failed (HTTP ${resp.status})`);
      try { return JSON.parse(text); } catch (e) { throw new Error(SESSION_ERROR); }
    },

    async summary() {
      if (this._summary) return this._summary;
      const client = this.clientId();
      const g = await this.json(`/mybenefitsww/spsplanservices/stockplans/relationships/clients/${client}/grant-summary`, { method: 'POST', body: JSON.stringify({ includeBalances: true, requestAwardDetails: true }) });
      const account = g && g.accounts && g.accounts[0] && g.accounts[0].accountNumber;
      if (!account) throw new Error(SESSION_ERROR);
      this._summary = { client, account, planTypes: g.fvaPlanIdTypes || [], participantType: g.participantType || '', quote: g.stockQuote || {} };
      return this._summary;
    },

    async fetchAccounts(log) {
      log('Fetching Fidelity stock plan account...');
      this._summary = null;
      const s = await this.summary();
      return [{ id: s.account, exportKey: s.account, type: 'Stock plan', name: `Fidelity Stock Plan …${last4(s.account)}`, currency: 'USD' }];
    },

    // Complete brokerage activity, in one-year windows (the API's limit).
    async activity(s, setProgress) {
      const today = BE.localToday();
      const rows = [];
      for (let y = HISTORY_START_YEAR; y <= Number(today.slice(0, 4)); y++) {
        setProgress(`Fidelity: activity ${y}`);
        const to = y === Number(today.slice(0, 4)) ? today : `${y}-12-31`;
        const j = await this.json(`/mybenefitsww/spshistoryservices/activities/transactions?clientId=${s.client}&fromDate=${y}-01-01&toDate=${to}`);
        rows.push(...((j && j.transactionList) || []));
      }
      return rows.map((x, i) => ({ x, i, date: day(x.transactionDate) })).sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i).map(r => r.x);
    },

    // RSU vest economics (FMV, tranche) — incomplete on Fidelity's side, used to enrich vests.
    async rsuHistory(s) {
      const tok = await this.json('/mybenefitsww/stockplans/api/txntoken');
      const headers = { txntoken: tok.txnTokenValue, 'x-requested-with': 'XMLHttpRequest' };
      const planId = (s.planTypes[0] && s.planTypes[0].planIds && s.planTypes[0].planIds[0]) || '';
      const out = new Map();
      // each vest once, by its distribution and grant: one distribution can release shares of two grants
      const add = (j) => { for (const t of (j && j.data && j.data.transactions) || []) out.set(`${t.distributionId}|${t.grantId}|${t.transactionDate}`, t); };
      const yesterday = addDays(BE.localToday(), -1);
      // the latest vests come with empty dates; windows ending today are refused
      add(await this.json(`/mybenefitsww/stockplans/api/account/${s.account}/transactions/view?fromDate=&toDate=&planId=${planId}`, { headers }));
      for (let y = HISTORY_START_YEAR; y <= Number(yesterday.slice(0, 4)); y++) {
        for (const [f, t] of [[`${y}-01-01`, `${y}-06-30`], [`${y}-07-01`, `${y}-12-31`]]) {
          if (f > yesterday) continue;
          try { add(await this.json(`/mybenefitsww/stockplans/api/account/${s.account}/transactions/view?fromDate=${f}&toDate=${t < yesterday ? t : yesterday}&planId=${planId}`, { headers })); } catch (e) { if (isFatal(e)) throw e; }
        }
      }
      return [...out.values()].map(t => ({ date: epochDay(t.transactionDate), grant: String(t.grantId || ''), tranche: String(t.distributionId || ''), qty: num(t.originalQuantity), fmv: num(t.fmvPrice), used: false }));
    },

    async fetchAccount(acct, range, log, setProgress) {
      const s = await this.summary();
      let partial = false;
      const base = { account_id: acct.id, institution_name: INSTITUTION, registered_type: 'none', isin: '', fee: '', withholding: '', balance: '', currency: 'USD', memo: '', tranche_id: '' };
      const pj = await this.json('/mybenefitsww/spsaccounts/api/position');
      const positions = (pj && pj.position) || [];
      const names = new Map(positions.map(p => [p.symbolValue, p.secDesc || p.symbolValue]));
      const nameOf = (sym) => names.get(sym) || (MMF.test(sym) ? 'Fidelity money market fund ' + sym : sym);
      const act = await this.activity(s, setProgress);
      setProgress('Fidelity: RSU vests');
      const rsu = await this.rsuHistory(s);
      const body = { planTypeIds: s.planTypes, exercisablePlanTypeIds: [], userDetails: { brokerageAccount: { accountNumber: s.account, authorizedAccount: false }, filActivated: false, participantType: s.participantType } };
      const plans = await this.json(`/mybenefitsww/spsplanservices/stockplans/relationships/clients/${s.client}/plans`, { method: 'POST', body: JSON.stringify(body) });
      if (!plans || !plans.plans) { log(`Fidelity: ${acct.name}: grants not available`); partial = true; }
      const grantList = ((plans && plans.plans) || []).flatMap(p => p.grants || []);
      const tranches = grantList.flatMap(g => (g.distributions || []).map(t => ({ g, t, date: day(t.vestingDate), qty: num(t.vestingQuantity), used: false })));
      const known = new Set(grantList.map(grantKey));
      const bal = await this.json('/mybenefitsww/spsaccounts/api/account-balance');
      const core = num(bal && bal.assetCurrencyBalance && bal.assetCurrencyBalance.coreBalance && bal.assetCurrencyBalance.coreBalance.value);
      // FMV of each vest from the RSU history; a vest it misses takes the FMV
      // of a vest on the same day (same stock, same price)
      const vestFmv = new Map();
      for (const x of act) {
        if (!/^YOU BOUGHT RSU/i.test(String(x.transactionType || ''))) continue;
        const d = day(x.transactionDate), q = num(x.quantity);
        const m = rsu.filter(r => !r.used && Math.abs(r.qty - q) < 1e-6 && dayGap(r.date, d) <= 5).sort((a, b) => dayGap(a.date, d) - dayGap(b.date, d))[0];
        if (m) m.used = true;
        vestFmv.set(x, m || null);
      }
      const sameDayFmv = (d) => { for (const [x, m] of vestFmv) if (m && dayGap(day(x.transactionDate), d) <= 1) return m.fmv; return 0; };
      const rows = [];
      const seen = {};
      const id = (d, type, sym, q, amt) => {
        const k = `fi_${last4(acct.id)}_${d.replace(/-/g, '')}_${slug(type)}_${sym}_${Math.round(Math.abs(q) * 1e4)}_${cents(amt)}`;
        seen[k] = (seen[k] || 0) + 1;
        return seen[k] > 1 ? `${k}_${seen[k]}` : k;
      };
      // US withholding on money-market dividends: per date + fund
      const nrTax = new Map();
      for (const x of act) {
        const t = String(x.transactionType || x.description || '');
        if (/NON-RESIDENT TAX/i.test(t)) { const k = day(x.transactionDate) + '|' + symOf(x); nrTax.set(k, (nrTax.get(k) || []).concat(x)); }
      }
      const divKeys = new Set(act.filter(x => /^DIVIDEND RECEIVED/i.test(String(x.transactionType || ''))).map(x => day(x.transactionDate) + '|' + symOf(x)));
      const unitsBy = new Map();
      const addUnits = (sym, q) => unitsBy.set(sym, (unitsBy.get(sym) || 0) + q);
      let costIn = 0, costHeld = 0, sharesHeld = 0; // AMZN average-cost check

      for (const x of act) {
        const type = String(x.transactionType || x.description || '').trim();
        const d = day(x.transactionDate);
        const sym = symOf(x);
        const q = num(x.quantity);
        const net = num(x.netAmount);
        const td = x.transactionDetail || {};
        const price = num(td.pricePerShare);
        const fee = num(td.fees || td.fee || td.dealingFee);
        const row = (extra) => rows.push({ ...base, date: BE.normalizeDate(d), symbol: '', security_name: '', quantity: '', price: '', ...extra });

        if (/^YOU BOUGHT RSU/i.test(type)) {
          // a vest: FMV from the RSU history (or the same day's vest), tranche from the plan schedule
          const m = vestFmv.get(x);
          const near = m ? 0 : sameDayFmv(d);
          const fmv = m ? m.fmv : near;
          if (!fmv) { log(`Fidelity: ${acct.name}: vest on ${d} has no FMV in the RSU history; its cost is missing`); partial = true; }
          // its tranche: same units within 5 days, nearest first, of the grant the RSU history names
          // when two grants share a distribution
          const named = m ? grantOfVest(m, grantList) : '';
          const tr = tranches.filter(t => !t.used && Math.abs(t.qty - q) < 1e-6 && dayGap(t.date, d) <= 5)
            .sort((a, b) => Number(grantKey(b.g) === named) - Number(grantKey(a.g) === named) || dayGap(a.date, d) - dayGap(b.date, d))[0];
          if (tr) tr.used = true;
          const grantNo = tr ? grantKey(tr.g) : named;
          const trancheNo = tr ? String(tr.t.distributionId) : (m ? m.tranche : '');
          row({ canonical_id: id(d, 'vest', sym, q, 0), activity_type: 'transfer_in', symbol: sym, security_name: nameOf(sym), quantity: units(q),
            price: fmv ? fmv.toFixed(4) : '', amount: fmv ? money(q * fmv) : '',
            memo: !fmv ? `RSU vest${grantNo ? ', grant ' + grantNo : ''}; FMV not available` : `RSU vest${grantNo ? ', grant ' + grantNo : ''}${m ? '' : "; FMV from the same day's vest"}`,
            // grant_id:tranche_id: Fidelity's distribution ids are per grant (Il Conto's tranche role takes the pair)
            // (a grant the grants file has; else the tranche alone, for Il Conto to match by its units)
            tranche_id: trancheNo && known.has(grantNo) ? `${grantNo}:${trancheNo}` : trancheNo });
          addUnits(sym, q);
          costIn += q * fmv; costHeld += q * fmv; sharesHeld += q;
        } else if (/^YOU SOLD/i.test(type)) {
          const qty = Math.abs(q);
          row({ canonical_id: id(d, 'sell', sym, qty, net), activity_type: 'sell', symbol: sym, security_name: nameOf(sym), quantity: units(qty),
            price: price ? price.toFixed(4) : (qty ? (Math.abs(net) / qty).toFixed(4) : ''), fee: fee ? money(fee) : '', amount: money(Math.abs(net)),
            memo: /VSP/i.test(type) ? 'sold at vest to cover tax' : '' });
          addUnits(sym, -qty);
          if (sharesHeld > 0) { const avg = costHeld / sharesHeld; costHeld -= avg * qty; sharesHeld -= qty; }
        } else if (/^JOURNALED .*TAX/i.test(type)) {
          row({ canonical_id: id(d, 'tax', '', 0, net), activity_type: 'cash_withdrawal', amount: money(-Math.abs(net)),
            memo: /federal/i.test(type) ? 'tax withheld at vest (CA federal)' : 'tax withheld at vest (local)' });
        } else if (/^WIRE TRANS FROM|^DEPOSIT|^EFT FROM/i.test(type)) {
          row({ canonical_id: id(d, 'deposit', '', 0, net), activity_type: 'cash_deposit', amount: money(Math.abs(net)) });
        } else if (/^WIRE TRANS TO|^DISBURSEMENT|^EFT TO|^WITHDRAWAL/i.test(type)) {
          row({ canonical_id: id(d, 'withdrawal', '', 0, net), activity_type: 'cash_withdrawal', amount: money(-Math.abs(net)) });
        } else if (MMF.test(sym) && /^(REINVESTMENT|TRANSFERRED|EXCHANGED)/i.test(type)) {
          // the core money-market fund is the account's cash: reinvested
          // dividends and switches between sweep funds move no money
        } else if (/^DIVIDEND RECEIVED/i.test(type) && MMF.test(sym)) {
          const taxRows = nrTax.get(d + '|' + sym) || [];
          const wh = -taxRows.reduce((t, r) => t + num(r.netAmount), 0);
          row({ canonical_id: id(d, 'interest', sym, 0, net), activity_type: 'interest', amount: money(net - wh), withholding: cents(wh) ? money(wh) : '',
            memo: `dividend of the core money market fund ${sym}` });
        } else if (/^DIVIDEND RECEIVED/i.test(type)) {
          const taxRows = nrTax.get(d + '|' + sym) || [];
          const wh = -taxRows.reduce((t, r) => t + num(r.netAmount), 0); // NR tax (−) less adjustments (+)
          row({ canonical_id: id(d, 'dividend', sym, 0, net), activity_type: 'dividend', symbol: sym, security_name: nameOf(sym),
            amount: money(net - wh), withholding: cents(wh) ? money(wh) : '' });
        } else if (/NON-RESIDENT TAX/i.test(type)) {
          if (!divKeys.has(d + '|' + sym)) {
            row({ canonical_id: id(d, 'taxadj', sym, 0, net), activity_type: net >= 0 ? 'cash_tax_refund' : 'cash_withdrawal', amount: money(net), memo: 'US withholding adjustment' });
          } // else folded into that dividend's withholding
        } else if (/^REINVESTMENT/i.test(type)) { // a reinvested dividend of a non-cash security
          row({ canonical_id: id(d, 'reinvest', sym, q, net), activity_type: 'buy', symbol: sym, security_name: nameOf(sym), quantity: units(q),
            price: (price || 1).toFixed(4), amount: money(-Math.abs(net || q * (price || 1))) });
          addUnits(sym, q);
        } else if (/^TRANSFERRED (FROM|TO)/i.test(type) && MMF.test(sym) && q) {
          // money-market switch: sell one fund, buy the other at 1.00
          const v = Math.abs(q);
          row({ canonical_id: id(d, q < 0 ? 'mmf-out' : 'mmf-in', sym, q, 0), activity_type: q < 0 ? 'sell' : 'buy', symbol: sym, security_name: nameOf(sym),
            quantity: units(q), price: '1.0000', amount: money(q < 0 ? v : -v) });
          addUnits(sym, q);
        } else if (/^EXCHANGED TO/i.test(type) && !q && !net) {
          // the switch's zero-unit companion row
        } else {
          log(`Fidelity: ${acct.name}: unknown activity "${type.replace(/\d+/g, '#')}" left out; check it in Il Conto`);
          partial = true;
        }
      }

      // holdings, units check, cost-basis check
      const today = BE.localToday();
      if (!(range.to && range.to < today)) {
        const held = new Map(positions.map(p => [p.symbolValue, p]));
        for (const p of positions.filter(p => !MMF.test(p.symbolValue))) {
          const b = p.assetPositionBalance || {};
          rows.push({ ...base, canonical_id: '', date: BE.normalizeDate(today), activity_type: 'holding', symbol: p.symbolValue, security_name: nameOf(p.symbolValue),
            quantity: units(num(p.quantity)), price: b.closingPrice ? num(b.closingPrice.value).toFixed(4) : '', amount: money(b.closingMktValue ? num(b.closingMktValue.value) : 0) });
        }
        for (const sym of unitsBy.keys()) if (!held.has(sym) && !MMF.test(sym)) rows.push({ ...base, canonical_id: '', date: BE.normalizeDate(today), activity_type: 'holding', symbol: sym, security_name: nameOf(sym), quantity: '0.0000', price: '', amount: '0.00' });
        for (const sym of new Set([...unitsBy.keys(), ...held.keys()].filter(x => !MMF.test(x)))) {
          if (Math.abs((unitsBy.get(sym) || 0) - (held.has(sym) ? num(held.get(sym).quantity) : 0)) > 0.0005) {
            log(`Fidelity: ${acct.name}: units of ${sym} don't match the position; some history may be missing`);
            partial = true;
          }
        }
        const amzn = positions.find(p => !MMF.test(p.symbolValue));
        const basis = amzn && amzn.assetPositionBalance && amzn.assetPositionBalance.totalCostBasis ? num(amzn.assetPositionBalance.totalCostBasis.value) : 0;
        if (basis) log(`Fidelity: ${acct.name}: cost basis from vests ${(costHeld / basis * 100).toFixed(1)}% of Fidelity's (average cost; FMV of vests in ${money(costIn)} total)`);
      }

      // cash: the core balance on the last cash_ row (Il Conto shows any gap)
      const cashRows = rows.filter(r => r.activity_type.startsWith('cash_'));
      if (cashRows.length) cashRows[cashRows.length - 1].balance = money(core);
      else rows.push({ ...base, canonical_id: `fi_${last4(acct.id)}_balance_${today.replace(/-/g, '')}`, date: BE.normalizeDate(today), activity_type: 'cash_balance', symbol: '', security_name: '', quantity: '', price: '', amount: '0.00', balance: money(core) });
      const ledger = rows.filter(r => r.activity_type.startsWith('cash_') || ['buy', 'sell', 'dividend', 'interest', 'fee'].includes(r.activity_type)).reduce((t, r) => t + cents(num(r.amount)), 0);
      if (ledger !== cents(core)) {
        log(`Fidelity: ${acct.name}: activity cash ${money(ledger / 100)} vs core balance ${money(core)}: Fidelity's activity doesn't explain all of the cash`);
        partial = true;
      }

      // grants file: tranches from the plans, minus ones vested before this account's history
      const first = act.length ? day(act[0].transactionDate) : today;
      const grantRows = [];
      const statusOf = (st) => ({ DISTRIBUTED: 'released', PENDING: 'unvested', VESTED: 'vested', FORFEITED: 'forfeited', CANCELLED: 'cancelled', CANCELED: 'cancelled', EXPIRED: 'expired' })[String(st).toUpperCase()] || String(st).toLowerCase();
      const symbol = s.quote.symbol || 'AMZN';
      for (const g of grantList) {
        for (const t of g.distributions || []) {
          const status = statusOf(t.status);
          if (status === 'released' && day(t.vestingDate) < addDays(first, -15)) continue; // vested elsewhere before the move
          grantRows.push({
            _file: 'grants', grant_id: grantKey(g), tranche_id: String(t.distributionId), account_id: acct.id, institution_name: INSTITUTION,
            plan_type: /option/i.test(g.grantType) ? 'option' : /psu/i.test(g.grantType) ? 'psu' : 'rsu', grant_date: day(g.grantDate),
            security_name: nameOf(symbol), symbol, isin: '', vest_date: day(t.vestingDate), units: String(num(t.vestingQuantity)), status,
            vested_units: status === 'released' || status === 'vested' ? String(num(t.vestingQuantity)) : '', strike: '', currency: 'USD',
            grant_fmv: num(g.grantPrice) ? String(num(g.grantPrice)) : '',
            memo: [`Fidelity grant ${g.grantId}`, status === 'unvested' && t.marketValue != null ? `current value ${num(t.marketValue)}` : ''].filter(Boolean).join('; '),
          });
        }
      }
      log(`Fidelity: ${acct.name}: ${act.length} activity rows, ${grantRows.length} tranches (${grantRows.filter(r => r.status === 'unvested').length} future)`);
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
          log(`Fidelity: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }
        status[acct.id] = res.partial ? 'partial' : 'complete';
        all = all.concat(BE.filterRange(res.rows, { [acct.id]: range }), res.grantRows);
      }
      const inv = all.filter(r => r._file !== 'grants').sort((a, b) => a.date.localeCompare(b.date));
      return { records: inv.concat(all.filter(r => r._file === 'grants')), status };
    },
  });
})();
