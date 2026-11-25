// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a run whose domains the popup, the side panel and the adapters
// page show (ADR-1002, decision 14). It reads its bank (contacted), never
// reaches two of its declared hosts (not contacted), and its page's code
// calls a synthetic tracker the extension may reach, a host it may not, and
// sends a write to the bank (all blocked); then it waits a while, so the
// test sees the domains live. Its manifest lists the tracker as known
// blocked (ADR-1011), so its note is shown wherever blocked hosts are.
defineAdapter(async (ctx) => {
  await ctx.fetch('https://bank.example/accounts');
  const sent = await ctx.page.run(async () => {
    const tried = async (url, init) => {
      try {
        return `answered ${(await fetch(url, init)).status}`;
      } catch {
        return 'blocked';
      }
    };
    const out = {
      tracker: await tried('https://tracker.example/collect?id=SYNTHETIC'),
      again: await tried('https://tracker.example/collect?id=SYNTHETIC-2'),
      unlisted: await tried('https://unlisted.test/pixel?id=SYNTHETIC'),
      write: await tried('https://bank.example/transfers', { method: 'POST', body: 'to=SYNTHETIC&amount=1' }),
      read: await tried('https://bank.example/accounts'),
    };
    await new Promise((resolve) => setTimeout(resolve, 6000));
    return out;
  });
  ctx.log(JSON.stringify(sent));
});
