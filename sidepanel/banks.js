// Bank directory for the side panel: registry + pure helpers (no DOM).
// Ids match BankExtract.detectBank(); last-export dates come from the
// lastExport:<bankId>:<exportKey> storage keys written by panel-storage.js.
'use strict';

(function () {
  const COUNTRIES = [
    { code: 'CA', name: 'Canada', flag: '🇨🇦' },
    { code: 'AU', name: 'Australia', flag: '🇦🇺' },
    { code: 'US', name: 'United States', flag: '🇺🇸' },
  ];

  const LIST = [
    { id: 'wealthsimple', name: 'Wealthsimple', country: 'CA', url: 'https://my.wealthsimple.com/app/login', badge: 'WS', color: '#1f1f1f', status: 'supported', aliases: ['ws', 'cash', 'invest'] },
    { id: 'td', name: 'TD EasyWeb', country: 'CA', url: 'https://easyweb.td.com/', badge: 'TD', color: '#008a3c', status: 'supported', aliases: ['td bank', 'visa'] },
    { id: 'td_webbroker', name: 'TD WebBroker', country: 'CA', url: 'https://webbroker.td.com/', badge: 'WB', color: '#00703a', status: 'supported', aliases: ['td', 'tfsa', 'rrsp', 'fhsa', 'investments'] },
    { id: 'bmo', name: 'BMO', country: 'CA', url: 'https://www1.bmo.com/banking/digital/ciam-mfe/login?lang=en', badge: 'BMO', color: '#0079c1', status: 'supported', aliases: ['bank of montreal'] },
    { id: 'tangerine', name: 'Tangerine', country: 'CA', url: 'https://www.tangerine.ca/app/', badge: 'T', color: '#f28c00', status: 'supported', aliases: [] },
    { id: 'ctfs', name: 'Canadian Tire Bank', country: 'CA', url: 'https://www.ctfs.com/', badge: 'CT', color: '#d6001c', status: 'supported', aliases: ['ctfs', 'triangle', 'mastercard'] },
    { id: 'canadalife', name: 'Canada Life', country: 'CA', url: 'https://my.canadalife.com/s/savings/your-portfolio', badge: 'CL', color: '#c8102e', status: 'supported', aliases: ['pension', 'group savings'] },
    { id: 'ubank', name: 'ubank', country: 'AU', url: 'https://www.ubank.com.au/welcome', badge: 'ub', color: '#7a3cff', status: 'supported', aliases: [] },
    { id: 'commbank', name: 'CommBank', country: 'AU', url: 'https://netbank.web.commbank.com.au/banking', badge: 'CBA', color: '#ffcc00', ink: '#111', status: 'supported', aliases: ['commonwealth bank', 'netbank', 'cba'] },
    { id: 'ing', name: 'ING', country: 'AU', url: 'https://www.ing.com.au/securebanking/', badge: 'ING', color: '#ff6200', status: 'supported', aliases: ['orange everyday', 'savings maximiser'] },
    { id: 'vanguard', name: 'Vanguard', country: 'AU', url: 'https://www.vanguard.com.au/personal/vanguardonline/client-dashboard', badge: 'V', color: '#96151d', status: 'supported', aliases: ['etf', 'investments'] },
    { id: 'morganstanley', name: 'Morgan Stanley at Work', country: 'US', url: 'https://atwork.morganstanley.com/solium/servlet/userLogin', badge: 'MS', color: '#002b51', status: 'supported', aliases: ['stockplan connect', 'shareworks', 'rsu', 'equity'] },
    { id: 'fidelity', name: 'Fidelity NetBenefits', country: 'US', url: 'https://nb.fidelity.com/static/mybenefits/netbenefitslogin/#/login', badge: 'F', color: '#368727', status: 'supported', aliases: ['stock plan services', 'rsu', 'equity'] },
    { id: 'australiansuper', name: 'AustralianSuper', country: 'AU', url: 'https://portal.australiansuper.com/', badge: 'AS', color: '#004b8d', status: 'supported', aliases: ['super', 'superannuation'] },
  ];

  const pad = (n) => String(n).padStart(2, '0');
  const dayNumber = (ymd) => Math.round(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 864e5);

  globalThis.Banks = {
    COUNTRIES,
    LIST,

    // Banks matching `query` (name, aliases, country), grouped by country in
    // COUNTRIES order; groups with no match are dropped.
    group(list, query) {
      const q = String(query || '').trim().toLowerCase();
      const out = [];
      for (const country of COUNTRIES) {
        const banks = list.filter(b => b.country === country.code && (!q ||
          [b.name, country.name, ...(b.aliases || [])].some(t => t.toLowerCase().includes(q))));
        if (banks.length) out.push({ country, banks });
      }
      return out;
    },

    // { bankId: latest YYYY-MM-DD } from raw chrome.storage.local items.
    summarize(items) {
      const out = {};
      for (const [k, v] of Object.entries(items || {})) {
        const m = k.match(/^lastExport:([^:]+):/);
        if (!m || !v || typeof v.date !== 'string') continue;
        if (!out[m[1]] || v.date > out[m[1]]) out[m[1]] = v.date;
      }
      return out;
    },

    relative(date, today) {
      if (!date) return { text: 'Never downloaded/checked', due: false };
      const n = dayNumber(today) - dayNumber(date);
      const text = n <= 0 ? 'Last download/check today' : n === 1 ? 'Last download/check yesterday' : `Last download/check ${n} days ago`;
      return { text, due: n > 30 };
    },

    // Directory card meta line: { text, due }.
    meta(bank, date, today) {
      if (bank.status === 'soon') return { text: 'Coming soon', due: false };
      return this.relative(date || null, today);
    },

    logFilename(d) {
      return `bank-extract-log-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
        `_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.txt`;
    },
  };
})();
