// SPDX-License-Identifier: MIT OR Apache-2.0
// Example Store (synthetic, store.example): receipts from its GraphQL API,
// with the authorization header the page itself sends to the API
// (capture_header), as `ilconto.receipts` version 1 receipts. A starting
// point for a store's adapter (ADR-0987).

const QUERY = `query Receipts($from: Date!) {
  receipts(from: $from) {
    items { barcode channel date time warehouse { number name }
      items { itemNumber upc description quantity unitPrice amount }
      subtotal taxes { code amount } total tenders { type last4 amount } }
  }
}`;
const TENDERS = { VISA: "card", MASTERCARD: "card", CASH: "cash", GIFT_CARD: "gift_card" };

function receipt(item) {
  return {
    id: item.barcode,
    kind: item.channel === "ONLINE" ? "online" : "in_store",
    date: item.date,
    ...(item.time ? { time: item.time } : {}),
    merchant: "Example Store",
    store_id: item.warehouse?.number ?? null,
    store_name: item.warehouse?.name ?? null,
    currency: "CAD",
    lines: item.items.map((line, i) => ({
      line_no: i + 1,
      item_code: line.itemNumber,
      ...(line.upc ? { gtin: line.upc } : {}),
      description: line.description,
      quantity: line.quantity,
      unit_price: line.unitPrice,
      amount: line.amount,
      ...(line.amount.startsWith("-") ? { kind: "discount", applies_to: i } : {}),
    })),
    subtotal: item.subtotal,
    taxes: item.taxes.map((tax) => ({ code: tax.code, amount: tax.amount })),
    total: item.total,
    tenders: item.tenders.map((tender) => ({
      method: TENDERS[tender.type] ?? "other",
      card_brand: TENDERS[tender.type] === "card" ? tender.type : null,
      card_last4: tender.last4,
      amount: tender.amount,
    })),
  };
}

defineAdapter(async (ctx) => {
  const authorization = await ctx.headers.captured("authorization", "api.store.example");
  if (authorization === null) {
    ctx.status("signed_out", { reason: "the page hasn't called its API: sign in first" });
    return;
  }
  const response = await ctx.fetch("https://api.store.example/graphql", {
    method: "POST",
    headers: { authorization },
    body: { query: QUERY, variables: { from: ctx.since ?? "2026-01-01" } },
  });
  if (response.status === 401) {
    ctx.status("signed_out", { reason: "the store refused the page's session" });
    return;
  }
  const items = response.ok ? response.json().data?.receipts?.items : undefined;
  if (!Array.isArray(items)) {
    ctx.status("site_changed", { reason: "the receipts answer changed" });
    return;
  }
  ctx.progress({ done: items.length, total: items.length });
  await ctx.output.receipts(items.map(receipt));
});
