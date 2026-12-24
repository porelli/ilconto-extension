// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only: a site that, signed in, asks the person to confirm it's them
// in a dialog of its page, which loads no page (as Bitstamp's strong
// authentication, 2026-12-24): until its page's storage says confirmed, the
// run ends signed out on a step-up (its last progress `needs_you:
// "step_up"`, with its reason); each run counted in the page's storage.
const REASON = "Example Bank asks you to confirm it's you: confirm it on its page";
defineAdapter(async (ctx) => {
  const confirmed = await ctx.page.run(() => {
    localStorage.setItem('ilconto-test-step-up-runs', String(Number(localStorage.getItem('ilconto-test-step-up-runs') || 0) + 1));
    return localStorage.getItem('ilconto-test-step-up') === 'confirmed';
  });
  if (!confirmed) {
    ctx.progress({ message: REASON, needs_you: 'step_up' });
    ctx.status('signed_out', { reason: REASON });
    return;
  }
  ctx.log('confirmed');
});
