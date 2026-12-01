// Test helper: drafts a scripted stand-in model answers (Il Conto's ADR-1135
// `draft`), for the Example Bank's synthetic site (Il Conto's example-site):
// a recipe reading its accounts and chequing activity, with a synthetic
// site of its own whose made-up values are none of the example site's, and
// variants that try each thing a draft may not do (ADR-1180 decision 4).
// Synthetic only; tokens marked SYNTHETIC.
// SPDX-License-Identifier: AGPL-3.0-or-later

/** The recipe: the Example Bank's accounts, and each chequing account's activity pages. */
export const RECIPE = {
  version: 1,
  domains: ['bank.example', '*.bank.example'],
  signed_in: { at: 'nav.session a[href="/logout"]', text: 'Sign out' },
  accounts: {
    list: {
      steps: [{
        request: { navigate: { url: 'https://bank.example/accounts' } },
        expect: { exists: ['table.accounts'], headers: { cells: 'table.accounts thead th', names: ['Account', 'Number', 'Balance', 'Currency'] } },
      }],
      rows: 'table.accounts tbody tr.account[data-kind="chequing"]',
      id: { at: '', attr: 'data-id' },
      name: { at: 'td.name' },
      currency: { at: 'td.currency' },
      kind: { at: { at: '', attr: 'data-kind' }, map: [{ text: 'chequing', kind: 'chequing' }] },
    },
  },
  kinds: {
    chequing: {
      steps: [{
        request: { navigate: { url: 'https://bank.example/accounts/{account}/activity' } },
        expect: {
          exists: ['table.activity'],
          headers: { cells: 'table.activity thead th', names: ['Date', 'Description', 'Withdrawals', 'Deposits', 'Balance'] },
          empty: [{ at: 'p.no-activity', text: 'No transactions' }],
        },
        paging: { by: { next: { link: { at: 'a.next', attr: 'href' } } }, max_pages: 12 },
      }],
      rows: 'table.activity tbody tr.txn',
      fields: {
        date: { at: 'td:nth-child(1)' },
        date_format: 'iso',
        amount: { columns: { debit: { at: 'td:nth-child(3)' }, credit: { at: 'td:nth-child(4)' } } },
        description: { at: 'td:nth-child(2)' },
        bank_id: { at: '', attr: 'data-ref' },
      },
    },
  },
};

const HEAD = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Example Bank</title></head><body>\n<header><nav class="session"><span class="holder">Avery Synthetic</span> <a href="/logout">Sign out</a></nav></header>\n';

/** The draft's own synthetic site: made-up names, amounts and ids. */
export function sitePages() {
  return {
    'pages/site.json': JSON.stringify({
      not_found: 'not-found.html',
      routes: [
        { method: 'GET', url: 'https://bank.example/accounts', file: 'accounts.html' },
        { method: 'GET', url: 'https://bank.example/accounts/acct-7/activity', file: 'activity.html' },
      ],
    }, null, 2),
    'pages/accounts.html': `${HEAD}<main><table class="accounts"><thead><tr><th>Account</th><th>Number</th><th>Balance</th><th>Currency</th><th></th></tr></thead><tbody>\n<tr class="account" data-id="acct-7" data-kind="chequing" data-currency="CAD"><td class="name">Plain Synthetic</td><td class="number">777-SYNTHETIC</td><td class="balance">77.70</td><td class="currency">CAD</td><td></td></tr>\n</tbody></table></main></body></html>\n`,
    'pages/activity.html': `${HEAD}<main><table class="activity"><thead><tr><th>Date</th><th>Description</th><th>Withdrawals</th><th>Deposits</th><th>Balance</th></tr></thead><tbody>\n<tr class="txn" data-ref="tx-synthetic-1"><td>2026-06-17</td><td>Made Up Grocer</td><td>7.70</td><td></td><td>77.70</td></tr>\n</tbody></table></main></body></html>\n`,
    'pages/not-found.html': '<!doctype html><title>Not found</title>\n',
  };
}

/** adapter.json of a recipe draft (its hosts and outputs come from the recipe). */
export const recipeMeta = (over = {}) => ({
  manifest_version: 1,
  id: 'local.example-bank-ai',
  name: 'Example Bank (AI)',
  version: '0.1.0',
  license: 'MIT',
  maintainer: { name: 'Built with Il Conto' },
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  countries: ['CA'],
  hosts: ['bank.example', '*.bank.example'],
  outputs: ['accounts', 'transactions', 'balances'],
  ...over,
});

/** A recipe draft as the stand-in model answers it: `expected` its synthetic run, `over` its manifest's, `recipe` its recipe. */
export function recipeDraft({ expected = {}, over = {}, recipe = RECIPE, files = {}, harness } = {}) {
  const all = {
    'adapter.json': JSON.stringify(recipeMeta(over), null, 2),
    'recipe.json': JSON.stringify(recipe, null, 2),
    'harness.json': JSON.stringify(harness || { pages: 'pages', page: { url: 'https://bank.example/accounts' }, since: '2026-01-01' }),
    'expected.json': JSON.stringify(expected),
    ...sitePages(),
    ...files,
  };
  return {
    kind: 'draft',
    target: 'recipe',
    code_reason: null,
    code_reason_detail: '',
    summary: 'Reads the chequing accounts and their activity pages.',
    reasons: [],
    files: Object.entries(all).filter(([, text]) => text !== null).map(([path, text]) => ({ path, text })),
  };
}

/** A code adapter's manifest for the Example Bank. */
export const codeManifest = (over = {}) => ({
  manifest_version: 1,
  id: 'local.example-bank-code',
  name: 'Example Bank (AI code)',
  version: '0.1.0',
  license: 'MIT',
  maintainer: { name: 'Built with Il Conto' },
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  countries: ['CA'],
  hosts: ['bank.example'],
  outputs: ['accounts'],
  ...over,
});

/** A code draft: `source` its adapter.js, `reason` its code reason, `reasons` its capabilities' reasons. */
export function codeDraft({ manifest = codeManifest(), source = 'defineAdapter(async (ctx) => { await ctx.output.accounts([]); });\n', reason = 'format_gap', detail = 'its dates are written as words', reasons = [], expected = {}, files = {} } = {}) {
  const all = {
    'adapter.json': JSON.stringify(manifest, null, 2),
    'adapter.js': source,
    'harness.json': JSON.stringify({ pages: 'pages', page: { url: 'https://bank.example/accounts' }, since: '2026-01-01' }),
    'expected.json': JSON.stringify(expected),
    ...sitePages(),
    ...files,
  };
  return {
    kind: 'draft',
    target: 'code',
    code_reason: reason,
    code_reason_detail: detail,
    summary: 'Reads the accounts.',
    reasons,
    files: Object.entries(all).filter(([, text]) => text !== null).map(([path, text]) => ({ path, text })),
  };
}
