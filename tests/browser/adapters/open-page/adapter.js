// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a bank whose history read answers its security page until its
// History page has loaded in the person's tab with its own scripts (as
// Bitstamp's card history after a fresh sign-in, the operator's finding of
// 2026-12-25). Its recent rows always read; cut by the security page, the run
// ends partial, keeping the history's days to read again (`resumes`, ADR-1005
// decision 16), its last progress naming the page (`needs_you: "page"`, ADR-1005
// decision 17). Given that part, it reads only it.
const ORIGIN = 'https://history.example';
const SAID = "History Bank's security check holds back the history until its History page has loaded in this tab: press Open History, or open it in this tab, and the export then carries on";
const PART = ['2026-01-01', '2026-06-30'];
const ACCOUNT = { account_id: 'SYNTHETIC-H1', institution_name: 'History Bank', source: 'history_bank', name: 'Everyday (SYNTHETIC)', currency: 'CAD', kind: 'chequing' };
defineAdapter(async (ctx) => {
  const kept = ctx.extension && ctx.extension.kept;
  const part = kept && kept.resumes && Array.isArray(kept.resumes.history) ? kept.resumes.history : null;
  await ctx.output.accounts([ACCOUNT]);
  const recent = await ctx.fetch(`${ORIGIN}/api/recent`);
  const rows = recent.json().transactions;
  const history = await ctx.fetch(part === null ? `${ORIGIN}/api/history` : `${ORIGIN}/api/history?from=${part[0]}&to=${part[1]}`);
  if (/^https:\/\/history\.example\/security\//.test(String(history.url))) {
    if (rows.length > 0) await ctx.output.transactions(rows);
    const missed = part || PART;
    ctx.progress({ message: SAID, needs_you: 'page', page: { url: `${ORIGIN}/history`, title: 'History' } });
    ctx.accountFailed(ACCOUNT.account_id, `${SAID} (the history from ${missed[0]} to ${missed[1]} wasn't read)`);
    if (ctx.extension && typeof ctx.extension.keep === 'function') await ctx.extension.keep({ resumes: { history: missed } });
    return;
  }
  const all = [...rows, ...history.json().transactions];
  if (all.length > 0) await ctx.output.transactions(all);
  ctx.log(`history read ${part === null ? 'whole' : `from ${part[0]} to ${part[1]}`}`);
  if (ctx.extension && typeof ctx.extension.keep === 'function') await ctx.extension.keep({ through: '2026-12-24' });
});
