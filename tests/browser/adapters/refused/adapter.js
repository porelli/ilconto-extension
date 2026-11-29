// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a run whose page reaches a host the guard lets through that
// the person's network refuses (ADR-1002 decision 31, amended 2026-11-29):
// a read of one of its declared hosts and a style sheet of a third party
// that may load style sheets, both refused at the connection, said
// "refused by your network"; that third party's script, which it may not
// load, blocked by the guard as before.
defineAdapter(async (ctx) => {
  await ctx.fetch('https://bank.example/accounts');
  const said = await ctx.page.run(async () => {
    const read = async (url) => {
      try {
        return `answered ${(await fetch(url, { mode: 'no-cors' })).status}`;
      } catch {
        return 'failed';
      }
    };
    const loaded = (tag, attrs) => new Promise((done) => {
      const e = document.createElement(tag);
      Object.assign(e, attrs);
      e.onload = () => done('loaded');
      e.onerror = () => done('failed');
      document.head.appendChild(e);
    });
    return {
      read: await read('https://api.refused.example/accounts'),
      styles: await loaded('link', { rel: 'stylesheet', href: 'https://styles.refused.example/site.css' }),
      script: await loaded('script', { src: 'https://styles.refused.example/x.js' }),
    };
  });
  ctx.log(JSON.stringify(said));
});
