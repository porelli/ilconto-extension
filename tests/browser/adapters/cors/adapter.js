// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only (ADR-1002, amendment of 2026-11-27): an API that answers CORS
// only without the page's cookies, as BIL's does, asked with them (the
// page's fetch() fails) and without (`credentials: "omit"`, it answers),
// while the page sends its own beacon, which the manifest knows: blocked,
// it fails nothing, and the failure isn't said as the guard's.
defineAdapter(async (ctx) => {
  await ctx.page.run(() => {
    setTimeout(() => fetch('/rb_7f?t=1', { method: 'POST', body: 'synthetic' }).catch(() => null), 100);
    return true;
  });
  const said = {};
  try {
    await ctx.fetch('https://api.bank.example/__test/open');
    said.include = 'answered';
  } catch (error) {
    said.include = `threw: ${error.message}`;
  }
  const open = await ctx.fetch('https://api.bank.example/__test/open', { credentials: 'omit' });
  said.omit = `${open.status} ${open.text()}`;
  ctx.log(JSON.stringify(said));
});
