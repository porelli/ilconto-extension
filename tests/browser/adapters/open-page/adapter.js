// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a bank whose history read answers its security page until its
// History page has loaded in the person's tab with its own scripts (as
// Bitstamp's card history after a fresh sign-in, the operator's finding of
// 2026-12-25). Its recent rows always read; cut by the security page, the run
// ends partial, keeping the history's days to read again (`resumes`, ADR-1005
// decision 16), its last progress naming the page (`needs_you: "page"`, ADR-1005
// decision 17). Given that part, it reads only it.
// It first gets its History page, as Bitstamp gets its Transaction History:
// when that answers its site check's script page instead (as Bitstamp's did
// on a tab open for hours, the operator's 1.0.20 retest of 2026-12-25), it
// stops there, before any read, signed out with the same `needs_you: "page"`.
const ORIGIN = 'https://history.example';
const SAID = "History Bank's security check holds back the history until its History page has loaded in this tab: press Open History, or open it in this tab, and the export then carries on";
const CHECKED = "History Bank's site check stopped the read until its History page has loaded in this tab: press Open History, or open it in this tab, and the export then carries on";
const PAGE = { url: `${ORIGIN}/history`, title: 'History' };
const PART = ['2026-01-01', '2026-06-30'];
const ACCOUNT = { account_id: 'SYNTHETIC-H1', institution_name: 'History Bank', source: 'history_bank', name: 'Everyday (SYNTHETIC)', currency: 'CAD', kind: 'chequing' };
defineAdapter(async (ctx) => {
  const kept = ctx.extension && ctx.extension.kept;
  const part = kept && kept.resumes && Array.isArray(kept.resumes.history) ? kept.resumes.history : null;
  const page = await ctx.fetch(PAGE.url, { headers: { accept: 'text/html' } });
  if (/<body>\s*<\/body>/.test(page.text())) {
    ctx.progress({ message: CHECKED, needs_you: 'page', page: PAGE });
    ctx.status('signed_out', { reason: CHECKED });
    return;
  }
  await ctx.output.accounts([ACCOUNT]);
  const recent = await ctx.fetch(`${ORIGIN}/api/recent`);
  const rows = recent.json().transactions;
  const history = await ctx.fetch(part === null ? `${ORIGIN}/api/history` : `${ORIGIN}/api/history?from=${part[0]}&to=${part[1]}`);
  if (/^https:\/\/history\.example\/security\//.test(String(history.url))) {
    if (rows.length > 0) await ctx.output.transactions(rows);
    const missed = part || PART;
    ctx.progress({ message: SAID, needs_you: 'page', page: PAGE });
    ctx.accountFailed(ACCOUNT.account_id, `${SAID} (the history from ${missed[0]} to ${missed[1]} wasn't read)`);
    if (ctx.extension && typeof ctx.extension.keep === 'function') await ctx.extension.keep({ resumes: { history: missed } });
    return;
  }
  const all = [...rows, ...history.json().transactions];
  if (all.length > 0) await ctx.output.transactions(all);
  ctx.log(`history read ${part === null ? 'whole' : `from ${part[0]} to ${part[1]}`}`);
  if (ctx.extension && typeof ctx.extension.keep === 'function') await ctx.extension.keep({ through: '2026-12-24' });
});
