// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a site whose token lives in its page's memory only, and which
// ends its session when a second tab of it loads (as BMO's did in a copy of
// the person's tab, 2026-12-19): the token captured from the page's own
// calls, then its accounts read with it.
defineAdapter(async (ctx) => {
  const authorization = await ctx.headers.captured('authorization');
  if (authorization === null) {
    ctx.status('signed_out', { reason: 'the page sent no session' });
    return;
  }
  // A while after, as a bank's run reads for minutes: the page's session has to hold meanwhile.
  await ctx.page.run(() => new Promise((resolve) => {
    setTimeout(resolve, 2000);
  }));
  const response = await ctx.fetch('https://session.example/api/accounts', { headers: { authorization } });
  if (response.status === 401) {
    ctx.status('signed_out', { reason: 'the session ended' });
    return;
  }
  if (!response.ok) throw new Error(`the accounts answered ${response.status}`);
  await ctx.output.accounts(response.json().accounts);
});
