// SPDX-License-Identifier: MIT OR Apache-2.0
// Example Shop (synthetic, shop.example): each order's charge from "Your
// payments", as `ilconto.receipts` version 1 receipts. Its pages are asked
// for by a POST that only reads (the page's own form posts the page
// number), at an address whose words Il Conto's browsers would refuse
// (`payments`): the manifest declares it by its exact address, a reviewed
// POST read (ADR-1363), as a real store's Your Payments is. A starting
// point for such a store's adapter.

const PAYMENTS = "https://www.shop.example/account/payments/transactions";
// At most this many pages a run.
const PAGES = 20;
const TENDERS = { VISA: "card", MASTERCARD: "card" };

function receipt(charge) {
  const card = TENDERS[charge.card?.brand] === "card";
  return {
    id: charge.order,
    kind: "online",
    date: charge.date,
    merchant: "Example Shop",
    currency: "CAD",
    lines: [{ line_no: 1, description: charge.item, amount: charge.amount }],
    total: charge.amount,
    tenders: [
      {
        method: card ? "card" : "other",
        card_brand: card ? charge.card.brand : null,
        card_last4: card ? charge.card.last4 : null,
        amount: charge.amount,
      },
    ],
  };
}

defineAdapter(async (ctx) => {
  const charges = [];
  let page = "1";
  for (let read = 0; page !== null && read < PAGES; read += 1) {
    const response = await ctx.fetch(PAYMENTS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { page },
    });
    if (response.status === 401 || response.status === 403) {
      ctx.status("signed_out", { reason: "the shop refused the page's session" });
      return;
    }
    const answer = response.ok ? response.json() : undefined;
    if (!Array.isArray(answer?.charges)) {
      ctx.status("site_changed", { reason: "Your payments' answer changed" });
      return;
    }
    charges.push(...answer.charges);
    page = typeof answer.next === "string" ? answer.next : null;
  }
  ctx.progress({ done: charges.length, total: charges.length });
  if (charges.length > 0) await ctx.output.receipts(charges.map(receipt));
});
