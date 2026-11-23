// Content script — BMO client + parser
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on www1.bmo.com
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  // -- Parser helpers --

  function bmoMapTxnCode(code, isCredit) {
    switch (code) {
      case 'CW': return isCredit ? 'DEPOSIT' : 'WITHDRAWAL';
      case 'DS': return 'BILL_PAYMENT';
      case 'PR': return 'PURCHASE';
      case 'MB': return 'WITHDRAWAL';
      case 'IN': return 'INTEREST';
      case 'SC': return 'FEE';
      default: return code;
    }
  }

  function bmoExtractEtransferName(descr) {
    const parts = descr.split(/\s+/);
    if (parts.length < 5) return '';
    const skip = parts.includes('AD') ? 4 : 3;
    const nameParts = [];
    for (let i = skip; i < parts.length; i++) {
      if (parts[i].length > 10 && /^[A-Za-z0-9]+$/.test(parts[i])) break;
      nameParts.push(parts[i]);
    }
    return nameParts.join(' ');
  }

  function bmoTxnToRecord(txn, accountId) {
    const amount = parseFloat(txn.txnAmount) || 0;
    const activityType = bmoMapTxnCode(txn.code, amount >= 0);

    let eTransferName = '';
    if ((txn.descr || '').includes('INTERAC ETRNSFR')) {
      eTransferName = bmoExtractEtransferName(txn.descr);
    }

    return BE.makeRecord({
      canonical_id: `bmo_${txn.txnDate}_${txn.txnAmount}_${(txn.descr || '').trim().substring(0, 20)}`,
      date: BE.normalizeDate(txn.txnDate || ''),
      account_id: accountId,
      activity_type: activityType,
      sub_type: txn.code || '',
      amount: BE.formatAmount(amount),
      currency: 'CAD',
      status: 'posted',
      description: (txn.descr || '').trim(),
      e_transfer_name: eTransferName,
      source: 'bmo_banking',
    });
  }

  // -- eStatement PDF parsing --
  // Layout (per account section, headed by the account number):
  //   "Sep 16 Opening balance 1,764.94"
  //   "Sep 18 INTERAC e-Transfer Received 1,500.00 264.94"   <- amount, then running balance
  //   long descriptions can wrap: "Sep 25 Pre-Authorized ..." / "BPY/FAC" / "68.81 171.73"
  //   "Oct 17 Closing totals 1,687.24 1,700.00"
  // There is a single amount column, so the sign comes from the running balance.

  const BMO_MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  const BMO_MONEY = '-?[\\d,]+\\.\\d{2}';
  const bmoCents = (s) => Math.round(parseFloat(String(s).replace(/,/g, '')) * 100);
  const bmoDigits = (s) => String(s || '').replace(/\D/g, '');

  function parseBmoStatement(lines, statementDate, log) {
    const stmtYear = parseInt(statementDate.slice(0, 4), 10);
    const stmtMonth = parseInt(statementDate.slice(5, 7), 10) - 1;
    const acctRe = /(\d{4} \d{4}-\d{3})/;
    const moneyRe = new RegExp(BMO_MONEY, 'g');
    const startRe = /^([A-Z][a-z]{2}) (\d{1,2}) (.*)$/;
    const tailRe = new RegExp(`(${BMO_MONEY}) (${BMO_MONEY})$`);
    const out = [];      // { account, date, description, cents }
    let account = null, prevBal = null, pending = null, mismatches = 0;

    const dateOf = (mon, day) => {
      const m = BMO_MONTHS[mon];
      const y = m > stmtMonth ? stmtYear - 1 : stmtYear; // Dec rows on a January statement
      return `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    };
    const finish = (text) => {
      const t = text.match(tailRe);
      if (!t) return false;
      const amount = bmoCents(t[1]), bal = bmoCents(t[2]);
      const desc = text.slice(0, t.index).trim();
      let cents = amount;
      if (prevBal !== null) {
        const delta = bal - prevBal;
        if (Math.abs(delta) === Math.abs(amount)) cents = delta;
        else { mismatches++; cents = delta; } // trust the printed running balance
      }
      out.push({ account, date: pending.date, description: desc, cents });
      prevBal = bal;
      pending = null;
      return true;
    };

    for (const raw of lines) {
      const line = String(raw || '').trim();
      if (!line) continue;
      // Account section header: an account number with no amounts on the line
      const a = line.match(acctRe);
      if (a && !(line.replace(acctRe, '').match(moneyRe))) {
        // "... # 0002 3684-257 (cont)" on the next page continues the same
        // section: keep the running balance, or the next row's sign is lost.
        if (a[1] !== account) { account = a[1]; prevBal = null; }
        pending = null;
        continue;
      }
      if (!account) continue;

      if (pending) {
        // continuation of a wrapped description
        pending.text += ' ' + line;
        if (finish(pending.text)) continue;
        if (pending.text.length > 400) pending = null; // give up on a runaway row
        continue;
      }
      const m = line.match(startRe);
      if (!m || BMO_MONTHS[m[1]] === undefined) continue;
      const rest = m[3];
      if (/^Opening balance/i.test(rest)) {
        const ob = rest.match(new RegExp(`(${BMO_MONEY})$`));
        if (ob) prevBal = bmoCents(ob[1]);
        continue;
      }
      if (/^Closing totals/i.test(rest)) { pending = null; continue; }
      pending = { date: dateOf(m[1], parseInt(m[2], 10)), text: rest };
      finish(pending.text);
    }
    if (mismatches) log(`BMO statement ${statementDate}: ${mismatches} amount(s) did not match the running balance (used the balance change)`);
    return out;
  }

  function parsePdfInBackground(base64Data) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ action: 'parse-pdf', base64Data }, (resp) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (resp && resp.error) reject(new Error(resp.error));
        else resolve((resp && resp.text) || '');
      });
    });
  }

  function bmoTxnKey(t) {
    return `${t.txnDate}|${(t.descr || '').trim()}|${t.txnAmount}`;
  }

  // -- Client --

  BE.registerBank('bmo', {
    name: 'BMO',

    makeHdrRq() {
      const now = new Date();
      return {
        ver: '1.0',
        channelType: 'OLB',
        appName: 'OLB',
        hostName: 'BDBN-HostName',
        clientDate: now.toISOString().replace('Z', ''),
        rqUID: 'REQ_' + Math.random().toString(16).substring(2, 18),
        clientSessionID: 'session-id',
        userAgent: navigator.userAgent,
        clientIP: '127.0.0.1',
      };
    },

    // -- Auth --
    // BMO's API (/api/cdb/) requires a DPoP-bound access token. The app keeps
    // the token in memory only, so the background script records the headers
    // of the app's own API calls; here we sign a fresh DPoP proof per request
    // with the app's own key (IndexedDB 'biometric-plugin' / 'dpop-keys').

    async getSessionHeaders() {
      const auth = await new Promise((resolve) => {
        chrome.runtime.sendMessage({ action: 'get-bmo-auth' }, (resp) => resolve(resp || null));
      });
      if (!auth || !auth.headers) {
        throw new Error('BMO: no session captured yet. Reload this BMO page (with the extension enabled), wait for your accounts to load, then try again.');
      }
      return auth.headers;
    },

    async getDpopKey() {
      const records = await new Promise((resolve, reject) => {
        const req = indexedDB.open('biometric-plugin');
        req.onerror = () => reject(new Error('BMO: cannot open DPoP key store'));
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('dpop-keys')) { db.close(); resolve([]); return; }
          const q = db.transaction('dpop-keys', 'readonly').objectStore('dpop-keys').getAll();
          q.onsuccess = () => { db.close(); resolve(q.result || []); };
          q.onerror = () => { db.close(); reject(new Error('BMO: cannot read DPoP key')); };
        };
      });
      const userId = localStorage.getItem('dpopUserId');
      const rec = records.find(r => userId && r.userId === userId) || records[0];
      if (!rec || !rec.privateKey || !rec.jwk) throw new Error('BMO: DPoP key not found. Make sure you are logged in.');
      return rec;
    },

    async makeDpopProof(method, path, accessToken) {
      const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const enc = (obj) => b64u(new TextEncoder().encode(JSON.stringify(obj)));
      const key = await this.getDpopKey();
      const header = { typ: 'dpop+jwt', alg: key.jwk.alg || 'PS256', jwk: key.jwk };
      const claims = {
        htu: path,
        htm: method,
        jti: crypto.randomUUID(),
        iat: Math.floor(Date.now() / 1000),
        ath: b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(accessToken))),
      };
      const input = enc(header) + '.' + enc(claims);
      const sig = await crypto.subtle.sign({ name: 'RSA-PSS', saltLength: 32 }, key.privateKey, new TextEncoder().encode(input));
      return input + '.' + b64u(sig);
    },

    async api(path, rqName, bodyRq, opts) {
      const method = (opts && opts.method) || 'POST';
      const session = await this.getSessionHeaders();
      const authName = Object.keys(session).find(h => h.toLowerCase() === 'authorization');
      const accessToken = String(session[authName] || '').replace(/^dpop\s+/i, '');
      const mfaName = Object.keys(session).find(h => h.toLowerCase() === 'x-bmo-mfa-device-token');

      const headers = { ...session };
      const xsrf = BE.getCookie('XSRF-TOKEN');
      if (xsrf) {
        for (const h of Object.keys(headers)) if (h.toLowerCase() === 'x-xsrf-token') delete headers[h];
        headers['X-XSRF-TOKEN'] = xsrf;
      }
      headers['Content-Type'] = 'application/json';
      headers['Accept'] = 'application/json';
      headers['X-Request-ID'] = 'REQ_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      headers['X-Original-Request-Time'] = new Date().toUTCString();
      headers['DPoP'] = await this.makeDpopProof(method, path, accessToken); // htu = path without query

      const hdrRq = this.makeHdrRq();
      if (mfaName) hdrRq.mfaDeviceToken = session[mfaName];

      const resp = await BE.pageFetch(path + ((opts && opts.query) || ''), {
        method,
        credentials: 'include',
        headers,
        body: method === 'GET' ? undefined : JSON.stringify({ [rqName]: { HdrRq: hdrRq, BodyRq: bodyRq } }),
      });
      if (resp.status === 401) {
        throw new Error('BMO: session token expired. Reload this BMO page, then try again.');
      }
      if (!resp.ok) throw new Error(`BMO ${path} failed (HTTP ${resp.status})`);

      const data = await resp.json();
      if (opts && opts.raw) return data;
      const rsName = Object.keys(data).find(k => k !== 'UnknownRs');
      const rs = rsName && data[rsName];
      if (rs && rs.HdrRs && rs.HdrRs.callStatus === 'Success') return rs.BodyRs;
      if (data.UnknownRs) {
        const errorList = data.UnknownRs.BodyRs && data.UnknownRs.BodyRs.errorList;
        throw new Error('BMO error: ' + ((errorList && errorList[0] && errorList[0].errorMessage) || 'Unknown error'));
      }
      throw new Error(`BMO: unexpected response from ${path}`);
    },

    async fetchEntitlements(log) {
      log('Fetching BMO account entitlements...');
      return this.api('/api/cdb/customer-access-entitlement/accounts/entitlements', 'EntitlementsRq', {});
    },

    async fetchAccountDetails(accountIndex, fromDate, toDate, log) {
      return this.api('/api/cdb/current-account/accountdetails/getBankAccountDetails', 'GetBankAccountDetailsRq', {
        accountIndex: String(accountIndex),
        limitNoTxns: '1500',
        filterFromDate: fromDate,
        filterToDate: toDate,
      });
    },

    // eStatements reach further back than the transaction API (~3 years):
    // back to account opening. Statements are listed per account index.
    async fetchStatementList(accountIndex, log) {
      await this.api('/api/cdb/document-services/estatements/initStatementOption', 'InitStatementOptionRq', {});
      const enc = await this.api('/api/cdb/document-services/estatements/getEStatementsEncryptedData', 'EStatementsEncryptedDataRq',
        { acctType: 'BA', inquiryAccountIndex: accountIndex });
      if (!enc || !enc.ecryptedData) throw new Error('BMO: no statement access token');
      const list = await this.api('/api/cdb/document-services/WebContentManager/getEDocumentsJSONList', null, null,
        { method: 'GET', query: '?encrypted_data=' + encodeURIComponent(enc.ecryptedData), raw: true });
      return (list.eDocuments || []).sort((a, b) => a.date.localeCompare(b.date));
    },

    async fetchStatementPdf(doc) {
      const url = '/api/cdb/document-services/WebContentManager/DownloadEStatementInPDFBOSServlet' +
        `?dummyParams=${encodeURIComponent(doc.dummyParams)}&token=${encodeURIComponent(doc.token)}&econfirmation=${encodeURIComponent(doc.econfirmation || 'false')}`;
      const resp = await fetch(BE.pageUrl(url), { credentials: 'include' });
      if (!resp.ok) throw new Error(`BMO statement ${doc.date} download failed (HTTP ${resp.status})`);
      const bytes = new Uint8Array(await resp.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    },

    // Statement rows for one account dated before `beforeDate` (YYYY-MM-DD),
    // limited to statements that can overlap `range`. Returns { rows, failed }.
    async fetchStatementRows(acct, beforeDate, log, setProgress, range) {
      const docs = await this.fetchStatementList(acct._index, log);
      // a statement dated on/after beforeDate can still hold earlier rows: keep one past it
      const needed = [];
      for (const d of docs) {
        // monthly statements: a document dated D covers roughly D-35 days..D
        const start = (() => { const x = new Date(d.date + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - 35); return x.toISOString().slice(0, 10); })();
        const overlaps = !range || ((!range.to || start <= range.to) && (!range.from || d.date >= range.from));
        if (overlaps) needed.push(d);
        if (beforeDate && d.date >= beforeDate) break;
      }
      log(`BMO statements: ${docs.length} available for ${acct.id} (${docs.length ? docs[0].date : '-'}..), reading ${needed.length}`);
      const rows = [];
      let failed = 0;
      for (let i = 0; i < needed.length; i++) {
        const d = needed[i];
        setProgress(`BMO statements: ${acct.name} ${d.date} (${i + 1}/${needed.length})`);
        try {
          const text = await parsePdfInBackground(await this.fetchStatementPdf(d));
          const parsed = parseBmoStatement(text.split('\n'), d.date, log)
            .filter(r => bmoDigits(r.account) === bmoDigits(acct.id) && (!beforeDate || r.date < beforeDate));
          rows.push(...parsed);
        } catch (e) {
          log(`BMO statements: ${d.date} skipped (${e.message})`);
          failed++;
        }
      }
      return { rows, failed };
    },

    async fetchAccounts(log) {
      const entitlements = await this.fetchEntitlements(log);
      const accounts = [];
      const bankAccts = entitlements.bankAccounts || [];

      for (let idx = 0; idx < bankAccts.length; idx++) {
        const acctNum = bankAccts[idx].accountNumber;
        try {
          const details = await this.fetchAccountDetails(idx, BE.daysAgo(1), BE.todayStr(), log);
          const d = details.bankAccountDetails;
          const plan = d.bankPlan || 'Bank Account';
          accounts.push({
            id: acctNum,
            type: 'Banking',
            name: `${plan} (${d.accountNumber})`,
            currency: d.currency || 'CAD',
            _index: idx,
          });
        } catch (e) {
          log(`BMO: Failed to get details for account ${idx}: ${e.message}`);
          accounts.push({
            id: acctNum,
            type: 'Banking',
            name: acctNum,
            currency: 'CAD',
            _index: idx,
          });
        }
      }

      return accounts;
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let allRecords = [];
      const status = {};

      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        let partial = false;
        let reachedFrom = false;
        let apiFailed = false;
        log(`BMO: Fetching transactions for ${acct.name || acct.id}`);
        let allTxns = [];
        let endDate = range.to ? new Date(range.to + 'T00:00:00Z') : new Date();

        for (let window = 0; window < 8; window++) {
          const startDate = new Date(endDate);
          startDate.setDate(startDate.getDate() - 180);
          const fromStr = startDate.toISOString().substring(0, 10);
          const toStr = endDate.toISOString().substring(0, 10);

          setProgress(`BMO: ${acct.name} window ${window} (${fromStr} to ${toStr})`);
          log(`BMO: fetching account ${acct.id} (index ${acct._index}) ${fromStr} to ${toStr} (window ${window})`);

          try {
            const details = await this.fetchAccountDetails(acct._index, fromStr, toStr, log);
            const txnCount = (details.bankAccountTransactions || []).length;
            const more = (details.bankAccountDetails.moreTxns || 'N');

            log(`BMO: got ${txnCount} transactions in window ${window} (moreTxns: ${more})`);

            // No early stop on an empty window: an account can have a quiet
            // half-year with older activity before it (8 windows ≈ 4 years).
            // Windows don't overlap, but drop rows a previous window already
            // returned (boundary safety). Count per key so genuine repeats
            // within a window (two identical purchases on one day) are kept.
            const prev = new Map();
            for (const t of allTxns) prev.set(bmoTxnKey(t), (prev.get(bmoTxnKey(t)) || 0) + 1);
            for (const t of details.bankAccountTransactions || []) {
              const k = bmoTxnKey(t);
              const n = prev.get(k) || 0;
              if (n > 0) { prev.set(k, n - 1); continue; }
              allTxns.push(t);
            }
          } catch (e) {
            if (window > 0) {
              log(`BMO: window ${window} failed, stopping: ${e.message}`);
              partial = true;
              break;
            }
            if (/session|expired|not logged in/i.test(e.message)) throw e; // affects every account
            if (!BE.isFullRange(range)) {
              // A range older than the API's ~3 years: statements cover it
              log(`BMO: ${acct.id}: ${fromStr}..${toStr} not available from the API (${e.message}); using statements`);
              break;
            }
            apiFailed = true;
            log(`BMO: skipped ${acct.id}: ${e.message}`);
            break;
          }

          if (range.from && fromStr <= range.from) { reachedFrom = true; break; }
          endDate = new Date(startDate);
          endDate.setDate(endDate.getDate() - 1);
        }

        if (apiFailed) { status[acct.id] = 'failed'; continue; }

        // Older history from eStatements (the API only serves ~3 years)
        const apiDates = allTxns.map(t => String(t.txnDate || '').slice(0, 10)).filter(Boolean).sort();
        const earliestApi = apiDates[0] || null;
        let stmtRows = [];
        if (reachedFrom) {
          log(`BMO statements: not needed for ${acct.id} — online history covers the export range`);
        } else {
          try {
            const res = await this.fetchStatementRows(acct, earliestApi, log, setProgress, range);
            stmtRows = res.rows;
            if (res.failed) partial = true;
          } catch (e) {
            log(`BMO statements: unavailable for ${acct.id} (${e.message})`);
            partial = true;
          }
        }
        if (stmtRows.length) {
          log(`BMO statements: added ${stmtRows.length} rows before ${earliestApi || 'API history'} for ${acct.id}`);
        }

        // Identical rows share date+amount+description IDs: keep them unique
        const usedIds = new Set();
        const records = allTxns.map(t => {
          const r = bmoTxnToRecord(t, acct.id);
          let id = r.canonical_id;
          for (let n = 2; usedIds.has(id); n++) id = `${r.canonical_id}_${n}`;
          usedIds.add(id);
          r.canonical_id = id;
          return r;
        });
        for (const r of stmtRows) {
          const rec = BE.makeRecord({
            canonical_id: `bmo_stmt_${r.date}_${(r.cents / 100).toFixed(2)}_${r.description.substring(0, 20)}`,
            date: BE.normalizeDate(r.date),
            account_id: acct.id,
            activity_type: r.cents >= 0 ? 'DEPOSIT' : 'WITHDRAWAL',
            amount: BE.formatAmount(r.cents / 100),
            currency: acct.currency || 'CAD',
            status: 'posted',
            description: r.description,
            source: 'bmo_estatement',
          });
          let id = rec.canonical_id;
          for (let n = 2; usedIds.has(id); n++) id = `${rec.canonical_id}_${n}`;
          usedIds.add(id);
          rec.canonical_id = id;
          records.push(rec);
        }
        const inRange = BE.filterRange(records, { [acct.id]: range });
        log(`BMO: ${inRange.length} records for ${acct.id}`);
        allRecords = allRecords.concat(inRange);
        status[acct.id] = partial ? 'partial' : 'complete';
      }

      allRecords.sort((a, b) => b.date.localeCompare(a.date));
      return { records: allRecords, status };
    },
  });
})();
