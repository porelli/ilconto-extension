// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a read-only run on a page whose own code calls trackers (a
// host the extension may reach, and one it may not), which the guard blocks
// and the run's notice lists, without failing the run.
defineAdapter(async (ctx) => {
  const sent = await ctx.page.run(async () => {
    const tried = async (url, init) => {
      try {
        return `answered ${(await fetch(url, init)).status}`;
      } catch {
        return 'blocked';
      }
    };
    const out = {
      tracker: await tried('https://tracker.example/pixel?id=1'),
      unlisted: await tried('https://unlisted.test/pixel?id=2'),
      beacon: navigator.sendBeacon('https://tracker.example/beacon', 'seen=1') ? 'queued' : 'refused',
    };
    const image = new Image();
    image.src = 'https://images.unlisted.test/i.png';
    await new Promise((resolve) => setTimeout(resolve, 500));
    out.read = await tried('https://bank.example/accounts');
    return out;
  });
  ctx.log(JSON.stringify(sent));
});
