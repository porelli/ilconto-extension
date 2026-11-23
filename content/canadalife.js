// Content script — Canada Life (group retirement plans: RRSP, DPSP, ...)
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on my.canadalife.com. Plans and their activity come from the
// site's Aura Apex actions, called through content/canadalife-page.js with
// the app's own session. Output is the investment CSV format (one file per
// plan): contributions as buys of fund units, reversals as sells, and a
// holdings snapshot when the export reaches today. Nothing here writes.
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  const C = 'MclawGrsaActivityPlansController';
  const SESSION_ERROR = 'Canada Life: not logged in or session expired. Reload Canada Life, log in, then try again.';
  const CONTEXT_ERROR = 'Canada Life: open any page of the site (or click a menu) so the extension can join the session, then try again.';
  const PAGE_ERROR = 'Canada Life: couldn\'t reach the page. Reload the Canada Life tab, then try again.';
  const isFatal = (e) => e && [SESSION_ERROR, CONTEXT_ERROR, PAGE_ERROR].includes(e.message);

  const addDays = (ymd, n) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  // Last day of a window starting at `ymd`: Canada Life allows at most a year.
  const yearEnd = (ymd) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() + 1); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
  const day = (s) => String(s || '').slice(0, 10);
  const cents = (n) => Math.round(Number(n) * 100);
  const title = (s) => String(s || '').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
  const fix = (n, d) => Math.abs(Number(n) || 0).toFixed(d);

  // "<fund>-<sub-account>" → [fund, sub-account]
  function splitVehicle(s) {
    const t = String(s || '');
    const i = t.lastIndexOf('-');
    return i > 0 ? [t.slice(0, i), t.slice(i + 1)] : [t, ''];
  }

  // Plan short name → Il Conto account tax type (blank when not a known wrapper)
  const TAX_TYPES = { RRSP: 'ca.rrsp', DPSP: 'ca.dpsp', TFSA: 'ca.tfsa', FHSA: 'ca.fhsa', RESP: 'ca.resp', RDSP: 'ca.rdsp' };

  function activityType(text) {
    if (/^new contribution$/i.test(text)) return 'buy';
    if (/^new contribution \(reversed\)$/i.test(text)) return 'sell';
    return null;
  }

  BE.registerBank('canadalife', {
    name: 'Canada Life',
    csvFormat: 'investment',

    getHint() {
      return 'Group retirement plans export as one investment CSV (all plans) for Il Conto investment accounts.';
    },

    detectCurrentAccount() {
      return null;
    },

    _injectPage() {
      if (this._pageReady) return this._pageReady;
      this._pageReady = new Promise((resolve) => {
        const done = (ok) => { window.removeEventListener('message', onReady); clearTimeout(timer); if (!ok) this._pageReady = null; resolve(ok); };
        const onReady = (e) => { if (e.source === window && e.data && e.data.type === 'be-cl-page-ready') done(true); };
        window.addEventListener('message', onReady);
        const timer = setTimeout(() => done(false), 5000);
        const s = document.createElement('script');
        s.src = chrome.runtime.getURL('content/canadalife-page.js');
        s.onload = () => s.remove();
        s.onerror = () => { s.remove(); done(false); };
        (document.head || document.documentElement).appendChild(s);
      });
      return this._pageReady;
    },

    // One Apex call through the page script → { returnValue } | { error }.
    async pageCall(msg) {
      if (!(await this._injectPage())) return { error: 'no-page' };
      const callId = 'cl-' + Math.random().toString(36).slice(2, 12);
      return new Promise((resolve) => {
        const timer = setTimeout(() => { window.removeEventListener('message', onMsg); resolve({ error: 'network' }); }, 120000);
        const onMsg = (e) => {
          if (e.source !== window || !e.data || e.data.type !== 'be-cl-response' || e.data.callId !== callId) return;
          window.removeEventListener('message', onMsg);
          clearTimeout(timer);
          resolve(e.data);
        };
        window.addEventListener('message', onMsg);
        window.postMessage({ type: 'be-cl-request', callId, ...msg }, '*');
      });
    },

    async apex(method, params) {
      const r = await this.pageCall({ classname: C, method, params });
      if (r.error === 'no-context') throw new Error(CONTEXT_ERROR);
      if (r.error === 'no-page') throw new Error(PAGE_ERROR);
      if (r.error === 'session') throw new Error(SESSION_ERROR);
      if (r.error) throw new Error(`Canada Life ${method} failed (${r.error})`);
      return r.returnValue;
    },

    async plans() {
      if (this._plans) return this._plans;
      const basic = await this.apex('getBasicUserData', {});
      const adminSystemId = basic && basic.targetAgreementMap && basic.targetAgreementMap.adminSystemId;
      if (!adminSystemId) throw new Error(SESSION_ERROR);
      const data = await this.apex('getPlanSelectionScreenData', { adminSystemId, language: 'en' });
      this._plans = ((data && data.plansList) || []).filter(p => p.StatusCode === 'A');
      return this._plans;
    },

    async fetchAccounts(log) {
      log('Fetching Canada Life plans...');
      this._plans = null;
      return (await this.plans()).map(p => ({
        id: p.agreementId,
        exportKey: p.agreementId,
        type: p.EnglishShortName,
        name: `${p.EnglishShortName} — ${title(p.LongNameEnglish)}`,
        currency: 'CAD',
        enrolled: day(p.EnrollmentDate),
        plan: p.EnglishShortName,
      }));
    },

    async fetchPlan(acct, range, log, setProgress) {
      const today = BE.localToday();
      const enrolled = acct.enrolled || '2000-01-01';
      const start = range.from && range.from > enrolled ? range.from : enrolled;
      const end = range.to && range.to < today ? range.to : today;
      const plan = acct.plan || acct.type || 'plan';
      let partial = false;
      const rows = [];
      const funds = new Set();
      let prevTotal = null, last = null;
      for (let from = start; from <= end; from = addDays(last.end, 1)) {
        const to = yearEnd(from) < end ? yearEnd(from) : end;
        setProgress(`Canada Life: ${plan} ${from.slice(0, 4)}–${to.slice(0, 4)}`);
        const rv = await this.apex('getActivityReportByPlanCode', { language: 'en', agreementId: acct.id, startDate: from, endDate: to });
        const m = rv && rv.activityReportMap;
        if (!m || !m.success || !m.data) throw new Error(`activity report ${from}…${to} unavailable`);
        const d = m.data;
        const details = (d.Summary && d.Summary.Details) || [];
        const opening = details.find(x => /^value of this plan on/i.test(x.Description));
        const flows = details.filter(x => x !== opening && !/market value/i.test(x.Description));
        const acts = d.Activities || [];
        // the activities must add up to the summary's contribution lines
        const flowCents = flows.reduce((t, x) => t + cents(x.Value), 0);
        const actCents = acts.reduce((t, a) => t + cents(a.Amount), 0);
        if (flowCents !== actCents) {
          log(`Canada Life: ${plan} ${from}…${to}: activities don't match the report summary; some may be missing`);
          partial = true;
        }
        // windows must join: opening = previous closing (and 0 at enrolment)
        const openCents = opening ? cents(opening.Value) : null;
        const expected = prevTotal !== null ? prevTotal : (from === enrolled ? 0 : null);
        if (expected !== null && openCents !== null && openCents !== expected) {
          log(`Canada Life: ${plan}: the report for ${from} doesn't start at the previous closing value`);
          partial = true;
        }
        prevTotal = d.Summary && d.Summary.Total ? cents(d.Summary.Total.Value) : null;
        for (const a of acts) {
          const [fund, sub] = splitVehicle(a.InvestmentVehicleAndAccountLongName);
          funds.add(fund);
          let type = activityType(a.Activity);
          if (!type) {
            log(`Canada Life: ${plan}: unknown activity "${a.Activity}" kept as is; check it in Il Conto`);
            partial = true;
            type = String(a.Activity);
          }
          rows.push({ date: day(a.Date), type, fund, sub, units: a.Units, price: a.InterestRateOrUnitPrice, amount: a.Amount });
        }
        last = { end: to, breakdown: d.Breakdown };
      }
      const holdings = [];
      if (last && last.end === today && !(range.to && range.to < today)) {
        const held = new Map();
        for (const ac of (last.breakdown && last.breakdown.AssetClasses) || []) {
          for (const v of ac.InvestmentVehicles || []) {
            const prev = held.get(v.InvestmentVehicleLongName);
            held.set(v.InvestmentVehicleLongName, prev
              ? { ...v, Units: prev.Units + v.Units, CurrentValue: prev.CurrentValue + v.CurrentValue }
              : v);
          }
        }
        if (!held.size && funds.size) {
          // no breakdown: never report every fund as sold out
          log(`Canada Life: ${plan}: the report has no fund breakdown; holdings not exported`);
          partial = true;
        } else {
          for (const [name, v] of held) holdings.push({ date: today, name, units: v.Units, price: v.CurrentPrice, value: v.CurrentValue });
          // a fund bought earlier but no longer held: an explicit zero position
          for (const f of funds) if (!held.has(f)) holdings.push({ date: today, name: f, units: 0, price: null, value: 0 });
          // on a full export, units bought minus sold must be what's held
          if (start === enrolled) {
            const net = new Map();
            for (const r of rows) net.set(r.fund, (net.get(r.fund) || 0) + Math.sign(Number(r.amount) || 0) * Math.abs(Number(r.units) || 0));
            for (const h of holdings) {
              if (Math.abs((net.get(h.name) || 0) - Number(h.units)) > 0.0005) {
                log(`Canada Life: ${plan}: units held in a fund don't match the units bought and sold; check its name and history`);
                partial = true;
                break;
              }
            }
          }
        }
      }
      return { rows, holdings, partial, plan };
    },

    toRecords(acct, plan, rows, holdings) {
      const seen = {};
      const agr = String(acct.id).replace(/[^A-Za-z0-9]/g, '').slice(-6);
      const slug = (t) => String(t || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const once = (id) => { seen[id] = (seen[id] || 0) + 1; return seen[id] > 1 ? `${id}_${seen[id]}` : id; };
      const base = { account_id: acct.id, institution_name: 'Canada Life', registered_type: TAX_TYPES[String(plan).toUpperCase()] || '', symbol: '', isin: '', fee: '', currency: acct.currency || 'CAD' };
      // cash as the plan saw it: a buy takes cash (negative), a sell returns it
      const signed = (type, amt) => (type === 'buy' ? -1 : type === 'sell' ? 1 : Math.sign(Number(amt)) || 1) * Math.abs(Number(amt) || 0);
      const out = [];
      for (const row of rows.map(r => ({
        ...base,
        // settled values only (date, type, cash, units), counted over whole
        // days before range trimming: stable across overlapping exports
        canonical_id: once(`cl_${plan}_${agr}_${r.date.replace(/-/g, '')}_${r.type.replace(/\W+/g, '')}_${slug(r.fund)}_${slug(r.sub)}_${Math.abs(cents(r.amount))}_${Math.abs(Math.round(Number(r.units) * 10000))}`),
        date: BE.normalizeDate(r.date),
        activity_type: r.type,
        security_name: r.fund,
        quantity: fix(r.units, 4),
        price: fix(r.price, 4),
        amount: signed(r.type, r.amount).toFixed(2),
        memo: r.sub,
      }))) {
        out.push(row);
        // The employer/payroll pays Canada Life directly: the contribution
        // comes INTO the plan (and a reversal goes back out) so the plan's
        // cash nets to zero once Il Conto books the buy's cash.
        if (row.activity_type === 'buy' || row.activity_type === 'sell') {
          out.push({
            ...base,
            canonical_id: `${row.canonical_id}_cash`,
            date: row.date,
            activity_type: row.activity_type === 'buy' ? 'cash_contribution' : 'cash_withdrawal',
            security_name: '', symbol: '', isin: '', quantity: '', price: '',
            amount: (-Number(row.amount)).toFixed(2),
            memo: row.memo,
          });
        }
      }
      for (const h of holdings) {
        out.push({
          ...base,
          canonical_id: '',
          date: BE.normalizeDate(h.date),
          activity_type: 'holding',
          security_name: h.name,
          quantity: fix(h.units, 4),
          price: h.price == null ? '' : fix(h.price, 4),
          amount: fix(h.value, 2),
          memo: '',
        });
      }
      return out;
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let all = [];
      const status = {};
      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        let res;
        try {
          if (!acct.enrolled) {
            const p = (await this.plans()).find(x => x.agreementId === acct.id);
            if (p) { acct.enrolled = day(p.EnrollmentDate); acct.plan = p.EnglishShortName; }
          }
          res = await this.fetchPlan(acct, range, log, setProgress);
        } catch (e) {
          if (isFatal(e)) throw e;
          log(`Canada Life: skipped ${acct.name}: ${e.message}`);
          status[acct.id] = 'failed';
          continue;
        }
        status[acct.id] = res.partial ? 'partial' : 'complete';
        const records = BE.filterRange(this.toRecords(acct, res.plan, res.rows, res.holdings), { [acct.id]: range });
        log(`Canada Life: ${acct.name}: ${res.rows.length} activities${res.holdings.length ? `, ${res.holdings.length} holding(s)` : ''}`);
        all = all.concat(records);
      }
      // oldest first: Il Conto reads running balances in file order (stable sort by date)
      all.sort((a, b) => a.date.localeCompare(b.date));
      return { records: all, status };
    },
  });
})();
