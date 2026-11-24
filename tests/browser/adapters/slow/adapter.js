// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a run that takes its time (until the test stops it).
defineAdapter(async (ctx) => {
  await ctx.page.run(() => new Promise((resolve) => {
    setTimeout(resolve, 20000);
  }));
  ctx.log('done');
});
