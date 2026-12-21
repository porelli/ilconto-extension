// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a single-page app run in the person's own tab whose app sends
// its authorized calls only when the person opens a page of it (a route
// change, no load), as BMO's did (the operator's run of 2026-12-21): the
// token captured from that call, then its accounts read with it. Signed out
// (its sign-in page), it says so at once.
defineAdapter(async (ctx) => {
  const state = await ctx.fetch('https://spa.example/api/state');
  if (!state.json().signed_in) {
    ctx.status('signed_out', { reason: 'signed out' });
    return;
  }
  const authorization = await ctx.headers.captured('authorization');
  if (authorization === null) {
    ctx.status('signed_out', { reason: 'the page sent no session yet' });
    return;
  }
  const response = await ctx.fetch('https://spa.example/api/accounts', { headers: { authorization } });
  if (!response.ok) throw new Error(`the accounts answered ${response.status}`);
  await ctx.output.accounts(response.json().accounts);
});
