// Content script — CTFS client + parser + PDF parsing
// SPDX-License-Identifier: AGPL-3.0-or-later
// Loaded only on www.ctfs.com
// pdf.min.js is loaded before this script in the manifest
'use strict';

(function () {
  const BE = globalThis.BankExtract;

  // -- PDF parsing helpers --
  // PDF extraction runs in the background script to avoid Firefox Xray
  // wrapper issues ("Permission denied to access autoAllocateChunkSize").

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

  const MONTH_MAP = {
    'Jan': 1, 'Feb': 2, 'Mar': 3, 'Apr': 4, 'May': 5, 'Jun': 6,
    'Jul': 7, 'Aug': 8, 'Sep': 9, 'Oct': 10, 'Nov': 11, 'Dec': 12,
  };

  function pdfResolveDate(month, day, periodStart, periodEnd) {
    const endYear = periodEnd.getFullYear();
    const startYear = periodStart.getFullYear();

    for (const year of [endYear, startYear]) {
      const d = new Date(year, month - 1, day);
      if (d.getMonth() !== month - 1) continue;
      const beforeStart = new Date(periodStart);
      beforeStart.setDate(beforeStart.getDate() - 5);
      const afterEnd = new Date(periodEnd);
      afterEnd.setDate(afterEnd.getDate() + 5);
      if (d >= beforeStart && d <= afterEnd) return d;
    }
    const fallback = new Date(endYear, month - 1, day);
    return isNaN(fallback) ? periodEnd : fallback;
  }

  function pdfExtractTrailingAmount(line) {
    const trimmed = line.trim();
    const re = /(-?)\$?([\d,]+\.\d{2})\s*$/;
    const match = trimmed.match(re);
    if (match) {
      const sign = match[1] === '-' ? -1 : 1;
      const amount = sign * parseFloat(match[2].replace(/,/g, ''));
      const end = match.index;
      return { desc: trimmed.substring(0, end).trimEnd(), amount };
    }
    return { desc: trimmed, amount: null };
  }

  function pdfFormatDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseStatementPeriod(text) {
    const re = /For the period:\s*(\w+ \d{1,2}, \d{4}) to (\w+ \d{1,2}, \d{4})/;
    const match = text.match(re);
    if (!match) return null;
    const start = new Date(match[1]);
    const end = new Date(match[2]);
    if (isNaN(start) || isNaN(end)) return null;
    return { start, end };
  }

  function parseStatementText(text) {
    const period = parseStatementPeriod(text);
    if (!period) throw new Error('Could not find statement period in PDF');

    const dateRe = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(.+)$/;

    const transactions = [];
    const lines = text.split('\n');
    let inSection = null; // null, 'PURCHASE', or 'PAYMENT'
    let i = 0;

    while (i < lines.length) {
      const line = lines[i].trim();

      // Detect section starts
      if (line.startsWith('Purchases - Card #')) {
        inSection = 'PURCHASE';
        i++;
        continue;
      }
      if (line.startsWith('Payments received')) {
        inSection = 'PAYMENT';
        i++;
        continue;
      }

      // Detect section ends
      if (line.startsWith('Total purchases for ') || line.startsWith('Total purchases $')
          || line.startsWith('Total purchases')) {
        inSection = null;
        i++;
        continue;
      }
      if (line.startsWith('Total payments received')) {
        inSection = null;
        i++;
        continue;
      }
      if (line.startsWith('Details of your Canadian Tire store purchases')
          || line.startsWith('Details of your interest')) {
        inSection = null;
        i++;
        continue;
      }

      if (!inSection) {
        i++;
        continue;
      }

      const sectionEndPatterns = [
        'Total purchases', 'Total payments received',
        'Details of your',
      ];

      const match = line.match(dateRe);
      if (match) {
        const tranMonth = MONTH_MAP[match[1]];
        const tranDay = parseInt(match[2], 10);
        const postMonth = MONTH_MAP[match[3]];
        const postDay = parseInt(match[4], 10);
        const rest = match[5];

        const tranDate = pdfResolveDate(tranMonth, tranDay, period.start, period.end);
        const postedDate = pdfResolveDate(postMonth, postDay, period.start, period.end);

        let { desc: description, amount } = pdfExtractTrailingAmount(rest);

        // Consume continuation lines
        i++;
        while (i < lines.length) {
          const next = lines[i].trim();

          if (!next) {
            if (amount !== null) break;
            i++;
            continue;
          }
          if (dateRe.test(next) || sectionEndPatterns.some(p => next.startsWith(p))) {
            break;
          }

          const { desc: contDesc, amount: contAmount } = pdfExtractTrailingAmount(next);
          if (contAmount !== null) {
            if (contDesc) description += ' ' + contDesc;
            amount = contAmount;
            i++;
            break;
          } else {
            description += ' ' + next;
          }
          i++;
        }

        if (amount === null) amount = 0;

        description = description.split(/\s+/).join(' ').trim();

        const merchantPrefix = description.replace(/[^A-Za-z0-9]/g, '').substring(0, 20).toUpperCase();
        const referenceNumber = `pdf_${pdfFormatDate(postedDate).replace(/-/g, '')}_${merchantPrefix}_${Math.round(Math.abs(amount) * 100)}`;

        transactions.push({
          type: inSection,
          merchant: description,
          amount: amount,
          tranDate: pdfFormatDate(tranDate),
          postedDate: pdfFormatDate(postedDate),
          referenceNumber: referenceNumber,
          merchantCity: '',
          merchantStateProv: '',
        });
        continue;
      }

      i++;
    }

    return transactions;
  }

  // -- CTFS parser --

  function ctfsTxnToRecord(txn, cardSuffix) {
    let activityType;
    switch (txn.type) {
      case 'PURCHASE': activityType = 'PURCHASE'; break;
      case 'PAYMENT': activityType = 'PAYMENT'; break;
      case 'RETURN': activityType = 'REFUND'; break;
      case 'CREDIT_ADJUSTMENT': activityType = 'REFUND'; break;
      default: activityType = txn.type || ''; break;
    }

    let description;
    const merchant = (txn.merchant || '').trim();
    const city = txn.merchantCity || '';
    const state = txn.merchantStateProv || '';

    if ((txn.type || '') === 'PAYMENT' && city) {
      description = merchant + ' ' + city;
    } else if ((txn.type || '') !== 'PAYMENT' && city && state) {
      description = `${merchant} (${city}, ${state})`;
    } else {
      description = merchant;
    }

    const dateRaw = txn.postedDate || txn.tranDate || '';

    return BE.makeRecord({
      canonical_id: 'ctfs_' + (txn.referenceNumber || ''),
      date: BE.normalizeDate(dateRaw),
      account_id: cardSuffix,
      activity_type: activityType,
      sub_type: txn.type || '',
      amount: BE.formatAmount(txn.amount || 0),
      currency: 'CAD',
      status: 'posted',
      description: description,
      source: 'ctfs',
    });
  }

  // -- Client --

  BE.registerBank('ctfs', {
    name: 'CTFS',

    getHeaders() {
      const csrf = BE.getCookie('csrftoken') || 'undefined';
      return {
        'Content-Type': 'application/json;charset=UTF-8',
        'Accept': 'application/json, text/plain, */*',
        'csrftoken': csrf,
        'csrf-token': 'undefined',
        'iv-user': '',
        'Referer': 'https://www.ctfs.com/content/dash/en/private/Summary.html',
      };
    },

    async postApi(path, body) {
      const resp = await BE.pageFetch(path, {
        method: 'POST',
        credentials: 'include',
        headers: this.getHeaders(),
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!resp.ok) {
        const text = await resp.text();
        throw new Error(`CTFS API ${path} failed (HTTP ${resp.status}): ${text.substring(0, 300)}`);
      }

      return resp.json();
    },

    async fetchProfile() {
      return this.postApi('/bank/v1/profile/retrieveProfile');
    },

    async fetchAccount(transientRef) {
      return this.postApi('/dash/v1/account/retrieveAccount', { transientReference: transientRef });
    },

    async fetchBillingDates(transientRef) {
      return this.postApi('/dash/v1/account/retrieveBillingDates', { transientReference: transientRef });
    },

    async fetchTransactionsByCategory(transientRef, category, statementDate) {
      const body = { category, transientReference: transientRef };
      if (statementDate) body.statementDate = statementDate;
      return this.postApi('/dash/v1/account/retrieveTransactions', body);
    },

    async fetchStatementPdf(transientRef, statementDate) {
      const body = { transientReference: transientRef, statementDate };
      return this.postApi('/dash/v1/account/retrieveStatement', body);
    },

    async fetchStatementDates(transientRef, log) {
      const dates = [];
      const today = new Date();
      let probe = new Date(2024, 7, 14); // Aug 14, 2024
      while (probe <= today) {
        const dateStr = probe.toISOString().substring(0, 10);
        try {
          const resp = await this.fetchStatementPdf(transientRef, dateStr);
          if (resp.data && resp.data.length > 0) {
            log(`CTFS: eStatement found for ${dateStr}`);
            dates.push(dateStr);
          }
        } catch (e) {
          // no statement for this date, skip
        }

        const nextMonth = probe.getMonth() + 1;
        if (nextMonth > 11) {
          probe = new Date(probe.getFullYear() + 1, 0, 14);
        } else {
          probe = new Date(probe.getFullYear(), nextMonth, 14);
        }
      }

      log(`CTFS: Found ${dates.length} eStatement dates`);
      return dates;
    },

    async fetchAndParseStatement(transientRef, statementDate, log) {
      const resp = await this.fetchStatementPdf(transientRef, statementDate);
      if (!resp.data || resp.data.length === 0) return [];

      const text = await extractTextFromPdf(resp.data);
      const txns = parseStatementText(text);
      log(`CTFS: Statement ${statementDate}: parsed ${txns.length} transactions from PDF`);
      return txns;
    },

    async fetchAccounts(log) {
      log('Fetching CTFS profile...');
      const profile = await this.fetchProfile();
      const accounts = [];

      for (const card of (profile.registeredCards || [])) {
        const transientRef = card.transientReference;
        try {
          const acctInfo = await this.fetchAccount(transientRef);
          const last4 = (card.maskedCardNbr || '').slice(-4);
          accounts.push({
            id: transientRef,
            // transientReference is issued per session: remember exports by card
            exportKey: last4 || transientRef,
            type: 'Credit Card',
            name: `Mastercard (****${last4})`,
            currency: 'CAD',
            _maskedCardNbr: card.maskedCardNbr || '',
          });
        } catch (e) {
          log(`CTFS: Failed to get account for card: ${e.message}`);
          accounts.push({
            id: transientRef,
            exportKey: (card.maskedCardNbr || '').slice(-4) || transientRef,
            type: 'Credit Card',
            name: transientRef.substring(0, 8),
            currency: 'CAD',
            _maskedCardNbr: card.maskedCardNbr || '',
          });
        }
      }

      return accounts;
    },

    async fetchTransactions(accounts, log, setProgress, ranges) {
      let allRecords = [];
      const status = {};
      // A billing/statement date D covers roughly D-35 days..D
      const overlaps = (date, range) => {
        if (BE.isFullRange(range)) return true;
        const d = String(date || '').slice(0, 10);
        if (!d) return true;
        const s = new Date(d + 'T00:00:00Z'); s.setUTCDate(s.getUTCDate() - 35);
        return (!range.to || s.toISOString().slice(0, 10) <= range.to) && (!range.from || d >= range.from);
      };

      for (const acct of accounts) {
        const range = BE.rangeFor(ranges, acct.id);
        let partial = false;
        const cardSuffix = (acct._maskedCardNbr || '').slice(-4) || acct.id.substring(0, 8);
        log(`CTFS: Fetching transactions for card ****${cardSuffix}`);

        let allTxns = [];

        // POSTED (current period)
        try {
          setProgress(`CTFS: ****${cardSuffix} - posted transactions`);
          const posted = await this.fetchTransactionsByCategory(acct.id, 'POSTED');
          log(`CTFS: ${(posted.transactions || []).length} posted (current) transactions`);
          allTxns = allTxns.concat(posted.transactions || []);
        } catch (e) {
          log(`CTFS: Warning: failed to fetch posted: ${e.message}`);
          partial = true;
        }

        // AUTHORIZED (pending)
        try {
          setProgress(`CTFS: ****${cardSuffix} - authorized transactions`);
          const auth = await this.fetchTransactionsByCategory(acct.id, 'AUTHORIZED');
          log(`CTFS: ${(auth.transactions || []).length} authorized (pending) transactions`);
          allTxns = allTxns.concat(auth.transactions || []);
        } catch (e) {
          log(`CTFS: Warning: failed to fetch authorized: ${e.message}`);
          partial = true;
        }

        // STATEMENTED (historical)
        try {
          setProgress(`CTFS: ****${cardSuffix} - fetching billing dates`);
          const datesResp = await this.fetchBillingDates(acct.id);
          const dates = (datesResp.dates || []).filter(d => overlaps(d, range));
          log(`CTFS: ${dates.length} billing periods available`);

          for (let i = 0; i < dates.length; i++) {
            const date = dates[i];
            setProgress(`CTFS: ****${cardSuffix} - statement ${i + 1}/${dates.length}`);
            try {
              const stmtResp = await this.fetchTransactionsByCategory(acct.id, 'STATEMENTED', date);
              log(`CTFS: Statement ${date}: ${(stmtResp.transactions || []).length} transactions`);
              allTxns = allTxns.concat(stmtResp.transactions || []);
            } catch (e) {
              log(`CTFS: Warning: failed to fetch statement ${date}: ${e.message}`);
              partial = true;
            }
          }
        } catch (e) {
          log(`CTFS: Warning: failed to fetch billing dates: ${e.message}`);
          partial = true;
        }

        // Deduplicate API transactions by referenceNumber
        const seen = new Set();
        allTxns = allTxns.filter(t => {
          if (!t.referenceNumber || seen.has(t.referenceNumber)) return false;
          seen.add(t.referenceNumber);
          return true;
        });
        const apiCount = allTxns.length;

        // Fetch eStatement PDFs for extended history
        // PDF parsing runs in background script (avoids Firefox Xray issues)
        {
          try {
            setProgress(`CTFS: ****${cardSuffix} - probing eStatement dates...`);
            const stmtDates = (await this.fetchStatementDates(acct.id, log)).filter(d => overlaps(d, range));

            // Build dedup keys from API transactions (postedDate + amount in cents)
            const apiDedupKeys = new Set();
            for (const t of allTxns) {
              const amountCents = Math.round((t.amount || 0) * 100);
              apiDedupKeys.add(`${t.postedDate}|${amountCents}`);
            }

            let pdfAdded = 0;
            for (let si = 0; si < stmtDates.length; si++) {
              const stmtDate = stmtDates[si];
              setProgress(`CTFS: ****${cardSuffix} - parsing PDF ${si + 1}/${stmtDates.length}`);
              try {
                const pdfTxns = await this.fetchAndParseStatement(acct.id, stmtDate, log);
                for (const txn of pdfTxns) {
                  const amountCents = Math.round(txn.amount * 100);
                  const key = `${txn.postedDate}|${amountCents}`;
                  if (!apiDedupKeys.has(key)) {
                    apiDedupKeys.add(key);
                    allTxns.push(txn);
                    pdfAdded++;
                  }
                }
              } catch (e) {
                log(`CTFS: Warning: failed to parse statement ${stmtDate}: ${e.message}`);
                partial = true;
              }
            }

            log(`CTFS: ${apiCount} API + ${pdfAdded} PDF = ${allTxns.length} total unique transactions`);
          } catch (e) {
            partial = true;
            log(`CTFS: Warning: PDF extraction skipped: ${e.message}`);
            log(`CTFS: Proceeding with ${apiCount} API transactions only`);
          }
        }

        // Records carry the card suffix as account_id: range by the panel id
        const records = BE.filterRange(allTxns.map(t => ({ ...ctfsTxnToRecord(t, cardSuffix), _rangeKey: acct.id })), ranges);
        log(`CTFS: ${records.length} records for ****${cardSuffix}`);
        allRecords = allRecords.concat(records);
        status[acct.id] = partial ? 'partial' : 'complete';
      }

      allRecords.sort((a, b) => b.date.localeCompare(a.date));
      return { records: allRecords, status };
    },
  });
})();
