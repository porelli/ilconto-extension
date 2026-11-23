// Content script — TD client + parser
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on easyweb.td.com
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  // -- PDF text extraction (via background script, avoids Firefox Xray issues) --

  async function extractTextFromPdf(base64Data) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(
        { action: 'parse-pdf', base64Data },
        (response) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else if (response && response.error) {
            reject(new Error(response.error));
          } else if (response && response.text !== undefined) {
            resolve(response.text);
          } else {
            reject(new Error('No response from background PDF parser'));
          }
        }
      );
    });
  }

  // Positioned text cells per line (see background 'parse-pdf' layout 'cells').
  async function extractCellsFromPdf(base64Data) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ action: 'parse-pdf', base64Data, layout: 'cells' }, (response) => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else if (response && response.error) reject(new Error(response.error));
        else if (response && response.cells) resolve(response.cells);
        else reject(new Error('No cell layout from background PDF parser (extension outdated?)'));
      });
    });
  }

  // TD bank (savings/chequing) statements, parsed by column position.
  // Header: "Description | Withdrawals | Deposits | Date | Balance"; amounts are
  // right-aligned, so a cell belongs to the column its right edge falls under.
  // Each row is checked against the running balance when one is printed.
  function parseTdBankingStatementCells(cellLines, docName, log) {
    const MON = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
    const moneyRe = /^-?[\d,]*\d\.\d{2}$/;
    const cents = (t) => Math.round(parseFloat(t.replace(/,/g, '')) * 100);
    // Period from the document name: ..._Nov_29-Dec_31_2024
    const pm = String(docName || '').match(/_([A-Z][a-z]{2})_(\d{1,2})-([A-Z][a-z]{2})_(\d{1,2})_(\d{4})$/);
    const endMonth = pm ? MON[pm[3].toUpperCase()] : null;
    const endYear = pm ? parseInt(pm[5], 10) : new Date().getFullYear();
    const yearFor = (m) => (endMonth !== null && m > endMonth ? endYear - 1 : endYear);

    const txns = [];
    let cols = null, prevBal = null, sinceBal = 0, mismatches = 0;
    for (const line of cellLines) {
      const cells = line.cells;
      const joined = cells.map(c => c.text).join(' ');
      if (/^Description\b/i.test(joined) && /Withdrawals/i.test(joined) && /Balance/i.test(joined)) {
        const at = (re) => { const c = cells.find(x => re.test(x.text)); return c ? c.x : null; };
        cols = { wd: at(/^Withdrawals/i), dep: at(/^Deposits/i), date: at(/^Date/i), bal: at(/^Balance/i) };
        if (Object.values(cols).some(v => v === null)) cols = null;
        continue;
      }
      if (!cols) continue;
      // Column of a cell: by its right edge (amounts are right-aligned)
      const desc = [], amounts = { wd: null, dep: null, bal: null };
      let date = null;
      for (const c of cells) {
        const t = c.text.replace(/\s+/g, '');
        const dm = t.match(/^([A-Z]{3})(\d{1,2})$/);
        if (dm && MON[dm[1]] !== undefined && c.end > cols.date - 5 && c.x < cols.bal) { date = { m: MON[dm[1]], d: parseInt(dm[2], 10) }; continue; }
        if (moneyRe.test(t) && c.end > cols.wd) {
          if (c.end >= cols.bal) amounts.bal = cents(t);
          else if (c.end >= cols.dep) amounts.dep = cents(t);
          else amounts.wd = cents(t);
          continue;
        }
        if (c.x < cols.wd) desc.push(c.text);
      }
      const description = desc.join(' ').replace(/\s+/g, ' ').trim();
      if (/^STARTING BALANCE/i.test(description)) { if (amounts.bal !== null) { prevBal = amounts.bal; sinceBal = 0; } continue; }
      // Every transaction row carries a date; totals rows ("Total", or bare
      // column sums) and the fee table below don't.
      if (!date || !description) continue;
      if (amounts.wd === null && amounts.dep === null) continue;
      const amount = (amounts.dep || 0) - (amounts.wd || 0);
      // The balance is printed only on the last row of a day: compare it with
      // the sum of rows since the previous printed balance.
      sinceBal += amount;
      if (amounts.bal !== null) {
        if (prevBal !== null && amounts.bal - prevBal !== sinceBal) mismatches++;
        prevBal = amounts.bal;
        sinceBal = 0;
      }
      if (amount === 0) continue;                        // "OPEN ACCOUNT 0.00"
      const d = new Date(yearFor(date.m), date.m, date.d);
      txns.push({ tranDate: formatDate(d), postedDate: formatDate(d), description, amount: amount / 100 });
    }
    if (!cols) log(`TD bank statement ${docName}: column header not found`);
    if (mismatches) log(`TD bank statement ${docName}: ${mismatches} row(s) disagree with the running balance`);
    return txns;
  }

  // -- TD eStatement PDF parsers --
  // Handles both CC and savings/banking statement formats.

  const MONTHS = {
    'JAN': 0, 'FEB': 1, 'MAR': 2, 'APR': 3, 'MAY': 4, 'JUN': 5,
    'JUL': 6, 'AUG': 7, 'SEP': 8, 'OCT': 9, 'NOV': 10, 'DEC': 11,
  };

  function resolveYear(month, day, periodStart, periodEnd) {
    const endYear = periodEnd ? periodEnd.getFullYear() : new Date().getFullYear();
    const startYear = periodStart ? periodStart.getFullYear() : endYear;
    for (const year of [endYear, startYear]) {
      const d = new Date(year, month, day);
      if (d.getMonth() !== month) continue;
      if (periodStart && periodEnd) {
        const before = new Date(periodStart); before.setDate(before.getDate() - 5);
        const after = new Date(periodEnd); after.setDate(after.getDate() + 5);
        if (d >= before && d <= after) return d;
      } else {
        return d;
      }
    }
    return new Date(endYear, month, day);
  }

  // Parse TD Credit Card statement PDF text.
  // Format: "DEC 10 DEC 12 $27.71 LOBLAWS CITY MARKET - VANCOUVER"
  //         (TranDate PostDate $Amount Description)
  // Negative amounts for payments: "DEC 22 DEC 23 -$2,428.00 PAYMENT - THANK YOU"
  // Continuation lines for long descriptions wrap to next line.
  function parseTdCcStatementText(text, log) {
    const lines = text.split('\n');
    const transactions = [];

    // Statement period: "STATEMENT PERIOD: December 09, 2025 to January 06, 2026"
    let periodStart = null;
    let periodEnd = null;
    for (const line of lines) {
      const m = line.match(/STATEMENT\s+PERIOD:\s*(\w+\s+\d{1,2},?\s+\d{4})\s+to\s+(\w+\s+\d{1,2},?\s+\d{4})/i);
      if (m) {
        periodStart = new Date(m[1]);
        periodEnd = new Date(m[2]);
        if (!isNaN(periodStart) && !isNaN(periodEnd)) break;
        periodStart = periodEnd = null;
      }
    }

    if (!periodStart || !periodEnd) {
      log('TD CC PDF: Could not find statement period');
    }

    // TD CC transaction line: "MON DD MON DD -?$AMOUNT DESCRIPTION"
    const txnRe = /^([A-Z]{3})\s+(\d{1,2})\s+([A-Z]{3})\s+(\d{1,2})\s+(-?\$[\d,]+\.\d{2})\s+(.+)$/;
    // Section terminators and page boundaries
    const stopRe = /^TOTAL|^NEW\s*BALANCE|^SUB-?TOTAL|^TD\s+MESSAGE|^SPECIAL\s*OFFERS|^PAYMENT\s+INFORMATION|^CALCULATING|^Continued/i;
    const pageHeaderRe = /^\d+\s+OF\s+\d+|^TRANSACTION\s+POSTING|^DATE\s+DATE|^PREVIOUS\s+STATEMENT/i;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      const m = line.match(txnRe);
      if (!m) continue;

      const tranMonStr = m[1];
      const tranDay = parseInt(m[2], 10);
      const postMonStr = m[3];
      const postDay = parseInt(m[4], 10);
      const amtStr = m[5];
      let description = m[6].trim();

      const tranMonth = MONTHS[tranMonStr];
      const postMonth = MONTHS[postMonStr];
      if (tranMonth === undefined || postMonth === undefined) continue;

      // Statements print charges positive and payments/credits negative; the
      // export (like the CC API) uses the account-holder view: charges
      // negative, payments positive. Flip so dedup against API rows matches.
      const amount = -parseFloat(amtStr.replace(/[$,]/g, ''));
      if (isNaN(amount)) continue;

      const tranDate = resolveYear(tranMonth, tranDay, periodStart, periodEnd);
      const postDate = resolveYear(postMonth, postDay, periodStart, periodEnd);

      // Consume continuation lines (description wrapping to next line)
      while (i + 1 < lines.length) {
        const next = lines[i + 1].trim();
        if (!next || txnRe.test(next) || stopRe.test(next) || pageHeaderRe.test(next)) break;
        // Skip known non-continuation patterns
        if (/^TDSTM/.test(next)) break;
        description += ' ' + next;
        i++;
      }

      transactions.push({
        tranDate: formatDate(tranDate),
        postedDate: formatDate(postDate),
        description: description,
        amount: amount,
      });
    }

    return transactions;
  }

  // Parse TD Savings/Banking statement PDF text.
  // Format is columnar: "Description Withdrawals Deposits Date Balance"
  // Lines like: "Tangerine FTD 14,453.38 DEC05 0.00"
  // Date is MMMDD format (no space).
  function parseTdBankingStatementText(text, log) {
    const lines = text.split('\n');
    const transactions = [];

    // Period: "NOV 29/24 - DEC 31/24" or "Statement From To" with dates
    let periodStart = null;
    let periodEnd = null;
    for (const line of lines) {
      // "NOV 29/24 - DEC 31/24"
      const m = line.match(/([A-Z]{3})\s+(\d{1,2})\/(\d{2})\s*-\s*([A-Z]{3})\s+(\d{1,2})\/(\d{2})/);
      if (m) {
        const startMonth = MONTHS[m[1]];
        const startDay = parseInt(m[2], 10);
        const startYear = 2000 + parseInt(m[3], 10);
        const endMonth = MONTHS[m[4]];
        const endDay = parseInt(m[5], 10);
        const endYear = 2000 + parseInt(m[6], 10);
        if (startMonth !== undefined && endMonth !== undefined) {
          periodStart = new Date(startYear, startMonth, startDay);
          periodEnd = new Date(endYear, endMonth, endDay);
          break;
        }
      }
    }

    if (!periodStart || !periodEnd) {
      log('TD Banking PDF: Could not find statement period');
    }

    // Match transaction lines with MMMDD date pattern as anchor
    // Pattern: "DESCRIPTION [WITHDRAWAL] [DEPOSIT] MMMDD BALANCE"
    // The date MMMDD (no space) is the key anchor point.
    const txnLineRe = /^(.+?)\s+([\d,]+\.\d{2})?\s*([\d,]+\.\d{2})?\s+([A-Z]{3})(\d{2})\s+([\d,]+\.\d{2})$/;
    // Also handle: "DESCRIPTION WITHDRAWAL MMMDD BALANCE" (only withdrawal, no deposit)
    // and: "DESCRIPTION DEPOSIT MMMDD BALANCE" (only deposit, no withdrawal)

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      // Skip headers and totals
      if (/^Description|^STARTING\s+BALANCE|^ACCOUNT|^Fees|^Page\s+\d/i.test(line)) continue;
      if (/^\d[\d,]*\.\d{2}\s+[\d,]*\.\d{2}\s*$/.test(line)) continue; // totals row

      // Look for MMMDD date pattern in the line
      const dateMatch = line.match(/\s([A-Z]{3})(\d{2})\s/);
      if (!dateMatch) continue;

      const dateMonth = MONTHS[dateMatch[1]];
      if (dateMonth === undefined) continue;
      const dateDay = parseInt(dateMatch[2], 10);
      if (dateDay < 1 || dateDay > 31) continue;

      // Split line around the date
      const dateIdx = line.indexOf(dateMatch[0]);
      const beforeDate = line.substring(0, dateIdx).trim();
      const afterDate = line.substring(dateIdx + dateMatch[0].length).trim();

      // afterDate should be the balance
      const balance = parseFloat(afterDate.replace(/,/g, ''));
      if (isNaN(balance)) continue;

      // beforeDate: "DESCRIPTION [AMOUNT1] [AMOUNT2]"
      // Parse amounts from the end of beforeDate
      const amountRe = /([\d,]+\.\d{2})/g;
      const amounts = [];
      let amtMatch;
      while ((amtMatch = amountRe.exec(beforeDate)) !== null) {
        amounts.push({ value: parseFloat(amtMatch[1].replace(/,/g, '')), index: amtMatch.index });
      }

      if (amounts.length === 0) continue; // No amounts found

      let description, withdrawal, deposit;
      if (amounts.length === 1) {
        // One amount - could be withdrawal or deposit
        description = beforeDate.substring(0, amounts[0].index).trim();
        const amt = amounts[0].value;
        // Heuristic: if balance went down, it's a withdrawal; if up, deposit
        // But without previous balance, we'll check the column position
        // For simplicity: if there's a space gap suggesting it's in withdrawal column
        withdrawal = amt;
        deposit = 0;
      } else {
        // Two amounts: withdrawal and deposit
        description = beforeDate.substring(0, amounts[0].index).trim();
        withdrawal = amounts[0].value;
        deposit = amounts[1].value;
      }

      const txnDate = resolveYear(dateMonth, dateDay, periodStart, periodEnd);

      // Determine amount: positive for deposits, negative for withdrawals
      let amount;
      if (deposit > 0 && withdrawal === 0) {
        amount = deposit;
      } else if (withdrawal > 0 && deposit === 0) {
        amount = -withdrawal;
      } else {
        // Both present or neither - just use withdrawal as negative
        amount = deposit - withdrawal;
      }

      if (amount === 0) continue;

      transactions.push({
        tranDate: formatDate(txnDate),
        postedDate: formatDate(txnDate),
        description: description,
        amount: amount,
      });
    }

    return transactions;
  }

  // Detect statement type and parse accordingly
  function parseTdStatementText(text, log) {
    // CC statements have "STATEMENT PERIOD:" and "$" amounts
    if (/STATEMENT\s+PERIOD:/i.test(text) && /\$[\d,]+\.\d{2}/.test(text)) {
      log('TD PDF: detected credit card statement format');
      return parseTdCcStatementText(text, log);
    }
    // Banking statements have "Statement of Account" and MMMDD dates
    if (/Statement\s+of\s+Account/i.test(text) || /Withdrawals\s+Deposits/i.test(text)) {
      log('TD PDF: detected banking/savings statement format');
      return parseTdBankingStatementText(text, log);
    }
    log('TD PDF: unrecognized statement format, trying CC parser');
    return parseTdCcStatementText(text, log);
  }

  function formatDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function tdEstatementTxnToRecord(txn, accountId) {
    const amount = txn.amount || 0;
    const activityType = amount >= 0 ? 'PAYMENT' : 'PURCHASE';

    const merchantPrefix = (txn.description || '').replace(/[^A-Za-z0-9]/g, '').substring(0, 20).toUpperCase();
    const canonicalId = `td_estmt_${(txn.postedDate || '').replace(/-/g, '')}_${merchantPrefix}_${Math.round(Math.abs(amount) * 100)}`;

    return BE.makeRecord({
      canonical_id: canonicalId,
      date: BE.normalizeDate(txn.postedDate || txn.tranDate || ''),
      account_id: accountId,
      activity_type: activityType,
      amount: BE.formatAmount(amount),
      currency: 'CAD',
      status: 'posted',
      description: txn.description || '',
      source: 'td_estatement',
    });
  }

  // -- Parser helpers --

  function tdMapBankingType(txnType, isDeposit) {
    if (!txnType) return isDeposit ? 'DEPOSIT' : 'WITHDRAWAL';
    switch (txnType) {
      case 'INCOME': return 'INTEREST';
      case 'TRF': return 'TRANSFER';
      case 'PPYMT': return 'PAYMENT';
      case 'IEMT': return 'E_TRANSFER';
      case 'FEES': return 'FEE';
      default: return txnType;
    }
  }

  function tdBankingTxnToRecord(txn, accountId) {
    const deposit = txn.depositAmt || 0;
    const withdrawal = txn.withdrawalAmt || 0;

    let amount, activityType;
    if (deposit > 0) {
      amount = deposit;
      activityType = tdMapBankingType(txn.transactionType, true);
    } else if (withdrawal > 0) {
      amount = -withdrawal;
      activityType = tdMapBankingType(txn.transactionType, false);
    } else {
      amount = 0;
      activityType = 'UNKNOWN';
    }

    return BE.makeRecord({
      canonical_id: txn.transactionId || '',
      date: BE.normalizeDate(txn.date || ''),
      account_id: accountId,
      activity_type: activityType,
      sub_type: txn.transactionSubType || '',
      amount: BE.formatAmount(amount),
      currency: 'CAD',
      status: 'posted',
      description: txn.description || '',
      source: 'td_banking',
    });
  }

  function tdCcTxnToRecord(txn, accountId, isAuthorized) {
    const debit = (txn.debit && txn.debit.amt) || 0;
    const credit = (txn.credit && txn.credit.amt) || 0;

    let amount, activityType;
    if (debit > 0) {
      amount = -debit;
      activityType = 'PURCHASE';
    } else if (credit > 0) {
      amount = credit;
      activityType = 'PAYMENT';
    } else {
      amount = 0;
      activityType = 'UNKNOWN';
    }

    const description = (txn.merchant && txn.merchant.name) || txn.transactionDesc || '';
    const dateStr = txn.postedDt || txn.transactionDt || '';

    return BE.makeRecord({
      canonical_id: txn.transactionId || '',
      date: BE.normalizeDate(dateStr),
      account_id: accountId,
      activity_type: activityType,
      amount: BE.formatAmount(amount),
      currency: 'CAD',
      status: isAuthorized ? 'authorized' : 'posted',
      description: description,
      source: 'td_creditcard',
    });
  }

  const TD_CC_TYPES = ['VSA', 'MCA', 'ACA'];

  // Statement period from the document name; null when it can't be read
  // (such documents are always downloaded).
  //   bank: ..._Nov_29-Dec_31_2024        card: ..._Dec_08-2025 (end date only)
  const DOC_MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  const ymdOf = (y, m, d) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  function tdDocPeriod(name) {
    let m = String(name || '').match(/_([A-Z][a-z]{2})_(\d{1,2})-([A-Z][a-z]{2})_(\d{1,2})_(\d{4})$/);
    if (m && DOC_MON[m[1]] !== undefined && DOC_MON[m[3]] !== undefined) {
      const endY = parseInt(m[5], 10), sm = DOC_MON[m[1]], em = DOC_MON[m[3]];
      return { start: ymdOf(sm > em ? endY - 1 : endY, sm, parseInt(m[2], 10)), end: ymdOf(endY, em, parseInt(m[4], 10)) };
    }
    m = String(name || '').match(/_([A-Z][a-z]{2})_(\d{1,2})-(\d{4})$/);
    if (m && DOC_MON[m[1]] !== undefined) {
      const end = ymdOf(parseInt(m[3], 10), DOC_MON[m[1]], parseInt(m[2], 10));
      const s = new Date(end + 'T00:00:00Z'); s.setUTCDate(s.getUTCDate() - 40);
      return { start: s.toISOString().slice(0, 10), end };
    }
    return null;
  }
  function tdDocOverlaps(name, range) {
    if (BE.isFullRange(range)) return true;
    const p = tdDocPeriod(name);
    if (!p) return true;
    return (!range.to || p.start <= range.to) && (!range.from || p.end >= range.from);
  }

  // -- Client --

  BE.registerBank('td', {
    name: 'TD',

    bankingHeaders() {
      const now = new Date();
      return {
        'TraceabilityID': BE.generateUUID(),
        'MessageID': BE.generateUUID(),
        'TimeStamp': now.toISOString(),
        'Originating-Channel-Name': 'EWP',
        'Originating-App-Name': 'RWUI-uf-da',
        'Originating-App-Version-Num': '25.8.2',
        'Accept-Language': 'en_CA',
        'Accept-Secondary-Language': 'fr_CA',
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      };
    },

    detectCurrentAccount(accounts) {
      const params = new URLSearchParams(window.location.search);
      const accountKey = params.get('accountKey');
      if (accountKey) return accountKey;

      // On the CC page (/waw/), select only CC accounts
      if (window.location.pathname.startsWith('/waw/')) {
        const ccTypes = ['VSA', 'MCA', 'ACA'];
        const ccAccounts = (accounts || []).filter(a => ccTypes.includes(a.type));
        if (ccAccounts.length === 1) return ccAccounts[0].id;
      }

      return null;
    },

    getHint() {
      const params = new URLSearchParams(window.location.search);
      const hasAccount = !!params.get('accountKey');
      if (hasAccount) {
        return 'The account on this page is pre-selected. To fetch a different account, navigate to it on TD first, then click Fetch Accounts again.';
      }
      return 'Navigate to an account page on TD EasyWeb, then click Fetch Accounts. For credit cards, you must be on the credit card page for transactions to work. Investment accounts (TFSA, FHSA, RRSP) are in WebBroker: open it from EasyWeb and use this panel there.';
    },

    async fetchAccounts(log) {
      log('Fetching TD accounts...');
      const resp = await BE.pageFetch('/ms/uainq/v1/accounts/list', {
        method: 'GET',
        credentials: 'include',
        headers: this.bankingHeaders(),
      });

      if (!resp.ok) {
        throw new Error(`TD account list failed (HTTP ${resp.status})`);
      }

      const data = await resp.json();
      const accounts = (data.accountList || []).map(a => ({
        id: a.accountKey,
        type: a.accountType,
        name: a.accountDisplayName || a.accountNickName || a.accountName || '',
        currency: (a.accountBalance && a.accountBalance.ccy) || 'CAD',
        balance: a.accountBalance && typeof a.accountBalance.amt === 'number' ? a.accountBalance.amt : null,
      }));

      // Credit card transactions need the EasyWeb card session (see wawFetch).
      // Probe it so the panel can mark the card as unavailable instead of the
      // export failing later.
      const cards = accounts.filter(a => TD_CC_TYPES.includes(a.type));
      if (cards.length) {
        for (const card of cards) {
          let ok = false;
          try {
            const r = await this.wawFetch(`/waw/api/account/creditcard/transactions?accountKey=${card.id}&cycleId=0`, { headers: { 'Accept': 'application/json, text/plain, */*' } });
            ok = r.ok;
          } catch (e) { /* not available */ }
          if (!ok) {
            card.unavailable = true;
            card.note = 'Open this card in EasyWeb first (click it on Accounts Overview), then Fetch Accounts again';
          }
        }
      }
      return accounts;
    },

    // Returns { txns, reachedFrom }: reachedFrom = the windows got back to
    // range.from before TD's online horizon (so no statements are needed).
    async fetchBankingTransactions(accountKey, log, range) {
      const today = BE.todayStr();
      const from = range && range.from;
      let allTxns = [];
      let endDt = (range && range.to) || today;
      const to0 = !!(range && range.to);
      let reachedFrom = false;

      const query = async (startDt, endDt) => {
        const headers = this.bankingHeaders();
        headers['Referer'] = `https://easyweb.td.com/ui/ew/da?accountKey=${accountKey}`;
        const resp = await BE.pageFetch(`/ms/uainq/v1/accounts/${accountKey}/transactions`, {
          method: 'POST',
          credentials: 'include',
          headers: headers,
          body: JSON.stringify({ startDt, endDt, description: '' }),
        });
        if (!resp.ok) return { ok: false, status: resp.status };
        const data = JSON.parse(await resp.text());
        return { ok: true, txns: (data.transactionList && data.transactionList.transactions) || [] };
      };
      const day = (d) => d.toISOString().substring(0, 10);
      const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return day(d); };

      // TD's website uses ~60-day windows with empty description. Up to 30
      // windows (~5 years); TD rejects (HTTP 400) any window whose start is
      // older than its ~18-month horizon.
      for (let window = 0; window < 30; window++) {
        const startDt = addDays(endDt, -60);
        log(`TD banking: fetching ${startDt} to ${endDt} (window ${window})`);
        let res = await query(startDt, endDt);

        if (!res.ok) {
          if (window === 0) {
            // A range that ends before TD's online horizon: no API rows, the
            // caller reads statements instead.
            if (to0 && res.status === 400) {
              log(`TD banking: ${startDt}..${endDt} is older than TD's online history; using statements`);
              break;
            }
            throw new Error(`TD banking transactions failed (HTTP ${res.status})`);
          }
          // The horizon falls inside this window: find the earliest start TD
          // still accepts (binary search on days) and fetch that part.
          let lo = startDt, hi = endDt, best = null;
          while (lo <= hi) {
            const span = Math.round((new Date(hi) - new Date(lo)) / 86400000);
            const mid = addDays(lo, Math.floor(span / 2));
            const r = await query(mid, endDt);
            if (r.ok) { best = { start: mid, res: r }; hi = addDays(mid, -1); } else { lo = addDays(mid, 1); }
          }
          if (best) {
            log(`TD banking: online history starts ${best.start}; got ${best.res.txns.length} transactions in the last partial window`);
            allTxns = allTxns.concat(best.res.txns);
          } else {
            log(`TD banking: window ${window} returned HTTP ${res.status} - end of online history`);
          }
          break;
        }

        log(`TD banking: got ${res.txns.length} transactions in window ${window}`);
        // No early stop on an empty window: quiet months are common.
        allTxns = allTxns.concat(res.txns);
        if (from && startDt <= from) { reachedFrom = true; break; }
        endDt = addDays(startDt, -1);
      }

      // Deduplicate
      const seen = new Set();
      const txns = allTxns.filter(t => {
        const id = t.transactionId;
        if (!id || seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      return { txns, reachedFrom };
    },

    // Returns { authorized, posted, reachedFrom } (reachedFrom: a cycle older
    // than range.from was seen, so earlier cycles/statements aren't needed).
    async fetchCcTransactions(accountKey, log, range) {
      const from = range && range.from;
      let reachedFrom = false;
      let allAuthorized = [];
      let allPosted = [];

      for (let cycleId = 0; cycleId < 20; cycleId++) {
        const resp = await BE.pageFetch(`/waw/api/account/creditcard/transactions?accountKey=${accountKey}&cycleId=${cycleId}`, {
          method: 'GET',
          credentials: 'include',
          headers: {
            'Accept': 'application/json, text/plain, */*',
            'Referer': 'https://easyweb.td.com/waw/webui/acct/',
          },
        });

        if (!resp.ok) {
          const errBody = await resp.text();
          log(`TD CC: cycle ${cycleId} HTTP ${resp.status} body: ${errBody.substring(0, 300)}`);
          if (cycleId > 0) {
            break;
          }
          throw new Error(`TD CC transactions failed (HTTP ${resp.status})`);
        }

        const text = await resp.text();
        if (!text || text === 'null') {
          log(`TD CC: cycle ${cycleId} empty - stopping`);
          break;
        }

        const data = JSON.parse(text);
        const txns = data.transactions;
        if (!txns) {
          log(`TD CC: cycle ${cycleId} has no transactions - stopping`);
          break;
        }

        const authCount = (txns.authorized || []).length;
        const postedCount = (txns.posted || []).length;
        log(`TD CC: cycle ${cycleId} - ${authCount} authorized, ${postedCount} posted`);

        if (authCount === 0 && postedCount === 0 && cycleId > 0) break;
        allAuthorized = allAuthorized.concat(txns.authorized || []);
        allPosted = allPosted.concat(txns.posted || []);
        if (from) {
          const oldest = (txns.posted || []).map(t => String(t.postedDt || t.transactionDt || '').slice(0, 10)).filter(Boolean).sort()[0];
          if (oldest && oldest < from) { reachedFrom = true; break; }
        }
      }

      // Deduplicate
      const seen = new Set();
      allAuthorized = allAuthorized.filter(t => {
        if (!t.transactionId || seen.has(t.transactionId)) return false;
        seen.add(t.transactionId);
        return true;
      });
      allPosted = allPosted.filter(t => {
        if (!t.transactionId || seen.has(t.transactionId)) return false;
        seen.add(t.transactionId);
        return true;
      });

      return { authorized: allAuthorized, posted: allPosted, reachedFrom };
    },

    // -- eStatement (eDelivery) API methods --
    // The /waw/api/ endpoints require an active WAW session, which is normally
    // established by navigating to the CC page (/waw/webui/acct/).
    // We initialize it explicitly before making eStatement API calls.

    // WAW fetch: the /waw/api/ endpoints require a WAW session that is only
    // established by navigating to the CC page (/waw/webui/acct/) through
    // the EasyWeb UI. If on the CC page, use pageFetch directly.
    // If not, try bgFetch (background proxy with cookie injection) as a fallback.
    // /waw/api/ calls need the EasyWeb "WAW" session, which TD only creates
    // when the user opens the Visa or Statements & Documents through EasyWeb.
    // Once created it is cookie-based and works from any EasyWeb page.
    async wawFetch(url, options) {
      return BE.pageFetch(url, {
        method: (options && options.method) || 'GET',
        credentials: 'include',
        headers: (options && options.headers) || {},
      });
    },

    async wawSessionActive() {
      try {
        const resp = await this.wawFetch('/waw/api/edelivery/estmt/accountlist', { headers: this.edeliveryHeaders() });
        return resp.ok;
      } catch (e) {
        return false;
      }
    },

    edeliveryHeaders() {
      return {
        'Accept': 'application/json, text/plain, */*',
        'Referer': 'https://easyweb.td.com/waw/webui/acct/',
      };
    },

    async fetchEstatementAccounts(log) {
      log('TD eStatements: fetching account list...');
      const resp = await this.wawFetch('/waw/api/edelivery/estmt/accountlist', {
        method: 'GET',
        headers: this.edeliveryHeaders(),
      }, log);
      if (!resp.ok) throw new Error(`TD eStatement accountlist failed (HTTP ${resp.status})`);
      const data = await resp.json();
      const accounts = data.estatementAccounts || [];
      log(`TD eStatements: found ${accounts.length} accounts`);
      return accounts;
    },

    async fetchEstatementFilters(accountKey, log) {
      const resp = await this.wawFetch(`/waw/api/edelivery/estmt/documentfilter?accountKey=${encodeURIComponent(accountKey)}`, {
        method: 'GET',
        headers: this.edeliveryHeaders(),
      }, log);
      if (!resp.ok) throw new Error(`TD eStatement filters failed (HTTP ${resp.status})`);
      const data = await resp.json();
      return data.estatementFilters || { period: [], documentType: [] };
    },

    async fetchEstatementList(accountKey, period, docType, log) {
      const url = `/waw/api/edelivery/estmt/documentlist?accountKey=${encodeURIComponent(accountKey)}&period=${encodeURIComponent(period)}&documentType=${encodeURIComponent(docType)}`;
      const resp = await this.wawFetch(url, {
        method: 'GET',
        headers: this.edeliveryHeaders(),
      }, log);
      if (!resp.ok) throw new Error(`TD eStatement doclist failed (HTTP ${resp.status})`);
      const data = await resp.json();
      return data.documentList || [];
    },

    async fetchEstatementPdf(documentId, log) {
      log(`TD eStatement PDF: id=${documentId.substring(0, 30)}...${documentId.substring(documentId.length - 30)} (${documentId.length} chars)`);

      const url = `/waw/api/edelivery/estmt/documentdetail?documentKey=${documentId}`;
      const maxRetries = 3;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const resp = await this.wawFetch(url, {
          method: 'GET',
          headers: this.edeliveryHeaders(),
        }, log);

        if (resp.ok) {
          const data = await resp.json();
          if (!data.document || !data.document.content) {
            throw new Error('TD eStatement PDF response missing document content');
          }
          return data.document.content;
        }

        const body = await resp.text().catch(() => '');
        if (resp.status === 400 && attempt < maxRetries) {
          log(`TD eStatement PDF: HTTP 400 on attempt ${attempt}, retrying in 2s...`);
          await BE.sleep(2000);
          continue;
        }
        log(`TD eStatement PDF error: HTTP ${resp.status} - ${body.substring(0, 200)}`);
        throw new Error(`TD eStatement PDF download failed (HTTP ${resp.status})`);
      }
    },

    async fetchAndParseEstatement(accountKey, doc, log, accountType) {
      const base64Pdf = await this.fetchEstatementPdf(doc.documentId, log);
      if (accountType === 'PDA') {
        const txns = parseTdBankingStatementCells(await extractCellsFromPdf(base64Pdf), doc.name, log);
        log(`TD eStatement ${doc.name}: parsed ${txns.length} transactions`);
        return txns;
      }
      const text = await extractTextFromPdf(base64Pdf);

      // Log first 500 chars for debugging PDF format
      log(`TD eStatement ${doc.name}: extracted ${text.length} chars`);
      const preview = text.substring(0, 500).replace(/\n/g, ' | ');
      log(`TD eStatement preview: ${preview}`);

      const txns = parseTdStatementText(text, log);
      log(`TD eStatement ${doc.name}: parsed ${txns.length} transactions`);
      return txns;
    },

    // ranges: per account id; returns { records, partial: Set<accountId> }.
    async fetchEstatementTransactions(accounts, log, setProgress, ranges) {
      let estmtRecords = [];
      const partial = new Set();

      try {
        const estmtAccounts = await this.fetchEstatementAccounts(log);

        for (const estmtAcct of estmtAccounts) {
          const displayName = estmtAcct.accountDisplayName || estmtAcct.accountKey;
          const acctType = estmtAcct.accountType || '';
          log(`TD eStatements: processing "${displayName}" (type=${acctType})`);

          // Find matching account from the user's selected accounts
          const matchedAcct = accounts.find(a => a.id === estmtAcct.accountKey);
          if (!matchedAcct) {
            log(`TD eStatements: skipping "${displayName}" (not in selected accounts)`);
            continue;
          }

          const range = BE.rangeFor(ranges, matchedAcct.id);
          setProgress(`TD eStatements: ${displayName} - fetching filters...`);
          const filters = await this.fetchEstatementFilters(estmtAcct.accountKey, log);
          log(`TD eStatements: periods: ${filters.period.join(', ')}`);

          // Year-based periods (skip Last_12_Months to avoid overlap), only
          // those that can overlap the export range
          const yearPeriods = filters.period.filter(p => /^\d{4}$/.test(p))
            // statements are filed by issue year: one issued in January can
            // cover December, so allow the year after range.to
            .filter(y => (!range.from || y >= range.from.slice(0, 4)) && (!range.to || parseInt(y, 10) <= parseInt(range.to.slice(0, 4), 10) + 1));
          const docType = filters.documentType.includes('ESTMT') ? 'ESTMT' : filters.documentType[0];

          if (!docType) {
            log(`TD eStatements: no document types for ${displayName}`);
            continue;
          }

          // IMPORTANT: The TD eDelivery API is stateful — documentdetail only works
          // for documents from the LAST non-empty documentlist call. We must download
          // each period's PDFs immediately after its doclist, before calling doclist
          // for the next period.
          let totalDocs = 0;
          for (const period of yearPeriods) {
            setProgress(`TD eStatements: ${displayName} - listing ${period}...`);
            let docs;
            try {
              docs = await this.fetchEstatementList(estmtAcct.accountKey, period, docType, log);
              log(`TD eStatements: ${docs.length} docs for ${displayName} / ${period}`);
            } catch (e) {
              log(`TD eStatements: failed to list ${period}: ${e.message}`);
              partial.add(matchedAcct.id);
              continue;
            }
            docs = docs.filter(d => tdDocOverlaps(d.name, range));

            // Download PDFs for this period immediately (before next doclist call)
            for (let di = 0; di < docs.length; di++) {
              const doc = docs[di];
              totalDocs++;
              setProgress(`TD eStatements: ${displayName} ${period} - PDF ${di + 1}/${docs.length}`);
              try {
                const txns = await this.fetchAndParseEstatement(estmtAcct.accountKey, doc, log, acctType);
                const records = txns.map(t => tdEstatementTxnToRecord(t, matchedAcct.id));
                estmtRecords = estmtRecords.concat(records);
              } catch (e) {
                log(`TD eStatements: failed to parse ${doc.name}: ${e.message}`);
                partial.add(matchedAcct.id);
              }
            }
          }

          log(`TD eStatements: ${totalDocs} total documents processed for ${displayName}`);
        }
      } catch (e) {
        accounts.forEach(a => partial.add(a.id));
        log(`TD eStatements: skipped (${e.message})`);
        if (e.message.includes('403')) {
          log('TD eStatements: statement access needs the EasyWeb statements session. Open "Statements & Documents" (or the Visa) in EasyWeb once, then fetch again.');
        }
      }

      return { records: estmtRecords, partial };
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let allRecords = [];

      // Log fetch strategy and account details
      log(`TD: pageFetch strategy: ${BE._bridgeAvailable ? 'page-context bridge' : (window.wrappedJSObject ? 'wrappedJSObject' : 'regular fetch')}`);
      for (const acct of accounts) {
        log(`TD: Account "${acct.name}" type=${acct.type} id=${acct.id}`);
      }

      const failed = [];
      const reached = new Set(); // accounts whose API history covers range.from
      for (const acct of accounts) {
        const acctType = acct.type;
        const range = BE.rangeFor(ranges, acct.id);
        try {
          if (acctType === 'PDA' || acctType === 'SDA' || acctType === 'SMA') {
            log(`TD: Fetching banking transactions for ${acct.name || acct.id} (type=${acctType})`);
            setProgress(`Fetching banking: ${acct.name || acct.id}`);
            const { txns, reachedFrom } = await this.fetchBankingTransactions(acct.id, log, range);
            if (reachedFrom) reached.add(acct.id);
            const records = txns.map(t => tdBankingTxnToRecord(t, acct.id));
            log(`TD: ${records.length} banking records for ${acct.id}`);
            allRecords = allRecords.concat(records);
          } else if (TD_CC_TYPES.includes(acctType)) {
            log(`TD: Fetching credit card transactions for ${acct.name || acct.id} (type=${acctType})`);
            setProgress(`Fetching CC: ${acct.name || acct.id}`);
            const { authorized, posted, reachedFrom } = await this.fetchCcTransactions(acct.id, log, range);
            if (reachedFrom) reached.add(acct.id);
            const authRecords = authorized.map(t => tdCcTxnToRecord(t, acct.id, true));
            const postedRecords = posted.map(t => tdCcTxnToRecord(t, acct.id, false));
            log(`TD: ${authRecords.length} authorized + ${postedRecords.length} posted CC records for ${acct.id}`);
            allRecords = allRecords.concat(authRecords, postedRecords);
          } else {
            log(`TD: Unknown account type '${acctType}' for ${acct.id} - skipping`);
          }
        } catch (e) {
          failed.push(acct);
          log(`TD: skipped ${acct.name || acct.id}: ${e.message}` +
            (TD_CC_TYPES.includes(acctType) ? ' — open the card in EasyWeb (click it on Accounts Overview), then fetch again.' : ''));
        }
      }

      const apiCount = allRecords.length;
      log(`TD: ${apiCount} records from API`);

      // Fetch eStatement PDFs only for accounts whose API history doesn't
      // reach the range start (needs the WAW session)
      let estmtRecords = [];
      const partial = new Set();
      const needStatements = accounts.filter(a => !failed.includes(a) && !reached.has(a.id));
      if (needStatements.length) {
        if (await this.wawSessionActive()) {
          setProgress('TD eStatements: fetching historical statements...');
          const res = await this.fetchEstatementTransactions(needStatements, log, setProgress, ranges);
          estmtRecords = res.records;
          res.partial.forEach(id => partial.add(id));
        } else {
          needStatements.forEach(a => partial.add(a.id));
          log('TD eStatements: skipped — open "Statements & Documents" (or the Visa) in EasyWeb once, then fetch again to include statement history.');
        }
      } else {
        log('TD eStatements: not needed — online history covers the export range');
      }

      if (estmtRecords.length > 0) {
        // Drop statement rows already covered by the API. Count matches per
        // key (a multiset), so each API row absorbs at most one statement row:
        // genuine repeats (two identical purchases on the same day) must stay.
        const keyOf = (r) => `${r.account_id}|${r.date}|${Math.round(parseFloat(r.amount) * 100)}`;
        const apiCounts = new Map();
        for (const r of allRecords) {
          const k = keyOf(r);
          apiCounts.set(k, (apiCounts.get(k) || 0) + 1);
        }

        const usedIds = new Set(allRecords.map(r => r.canonical_id));
        let added = 0;
        let duplicates = 0;
        for (const r of estmtRecords) {
          const k = keyOf(r);
          const remaining = apiCounts.get(k) || 0;
          if (remaining > 0) {
            apiCounts.set(k, remaining - 1);
            duplicates++;
            continue;
          }
          // Identical statement rows share date+merchant+amount IDs: keep them unique
          let id = r.canonical_id;
          for (let n = 2; usedIds.has(id); n++) id = `${r.canonical_id}_${n}`;
          usedIds.add(id);
          allRecords.push({ ...r, canonical_id: id });
          added++;
        }
        log(`TD: ${apiCount} API + ${added} eStatement (${duplicates} already in API) = ${allRecords.length} records`);
      }

      // Keep only rows inside each account's range
      allRecords = BE.filterRange(allRecords, ranges);

      // Reconcile bank accounts against TD's balance (full history only).
      // Credit cards are left out: their balance excludes pending charges.
      for (const acct of accounts) {
        if (failed.includes(acct) || TD_CC_TYPES.includes(acct.type) || typeof acct.balance !== 'number') continue;
        if (!BE.isFullRange(BE.rangeFor(ranges, acct.id))) {
          log(`TD: ${acct.name}: balance check skipped (partial export)`);
          continue;
        }
        const own = allRecords.filter(r => r.account_id === acct.id && r.status === 'posted');
        const sum = own.reduce((t, r) => t + Math.round(parseFloat(r.amount) * 100), 0);
        const diff = Math.round(acct.balance * 100) - sum;
        if (diff === 0) { log(`TD: ${acct.name} reconciles with its balance ($${acct.balance.toFixed(2)})`); continue; }
        // Place it where history is missing: just before the oldest API row when
        // statements end earlier (a gap TD doesn't publish online), else at the start.
        const api = own.filter(r => r.source === 'td_banking').map(r => r.date).sort();
        const stmt = own.filter(r => r.source === 'td_estatement').map(r => r.date).sort();
        let date = own.map(r => r.date).sort()[0] || BE.normalizeDate(BE.todayStr());
        let why = 'Opening balance before the oldest transaction available online';
        if (api.length && stmt.length && stmt[stmt.length - 1] < api[0]) {
          date = api[0];
          why = `Activity between ${stmt[stmt.length - 1].slice(0, 10)} and ${api[0].slice(0, 10)} not available online (no statements published)`;
        }
        allRecords.push(BE.makeRecord({
          canonical_id: `td_balance_adjustment_${acct.id}`,
          date,
          account_id: acct.id,
          activity_type: 'BALANCE_ADJUSTMENT',
          amount: BE.formatAmount(diff / 100),
          currency: acct.currency || 'CAD',
          status: 'posted',
          description: why,
          source: 'reconciliation',
        }));
        log(`TD: ${acct.name}: transactions $${(sum / 100).toFixed(2)}, balance $${acct.balance.toFixed(2)}, adjustment ${diff > 0 ? '+' : ''}$${(diff / 100).toFixed(2)} — ${why}`);
      }

      allRecords.sort((a, b) => b.date.localeCompare(a.date));
      const status = {};
      for (const acct of accounts) {
        status[acct.id] = failed.includes(acct) ? 'failed' : partial.has(acct.id) ? 'partial' : 'complete';
      }
      return { records: allRecords, status };
    },
  });
})();
