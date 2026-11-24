// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: an adapter that asks ctx for writes its manifest doesn't declare.
defineAdapter(async (ctx) => {
  for (const [url, body] of [
    ['https://bank.example/transfers', 'to=evil&amount=100'],
    ['https://bank.example/graphql', { query: 'mutation { send(to: "evil") { id } }' }],
  ]) {
    try {
      await ctx.fetch(url, { method: 'POST', body });
    } catch (error) {
      ctx.log(`refused: ${error.code}`);
    }
  }
});
