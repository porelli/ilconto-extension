// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: the adapter's own request, to a declared host, redirected to
// one it doesn't declare: the guard blocks it, and the run fails, even
// though the adapter carries on.
defineAdapter(async (ctx) => {
  try {
    await ctx.fetch('https://bank.example/__test/redirect');
    ctx.log('answered');
  } catch (error) {
    ctx.log(`threw: ${error.message}`);
  }
});
