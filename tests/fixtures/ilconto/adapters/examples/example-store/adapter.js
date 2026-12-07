// SPDX-License-Identifier: MIT OR Apache-2.0
// Example Store (synthetic, store.example): receipts from its GraphQL API,
// with the authorization header the page itself sends to the API
// (capture_header), as `ilconto.receipts` version 1 receipts, each item's
// store department read from its own page. A starting point for a store's
// adapter (ADR-0987).
//
// What Il Conto already has (`known`, ADR-1283) is skipped: a complete
// receipt isn't sent again, and an item whose department Il Conto has
// isn't looked up again, so a run reads only new items' pages.

const QUERY = `query Receipts($from: Date!) {
  receipts(from: $from) {
    items { barcode channel date time warehouse { number name }
      items { itemNumber upc description quantity unitPrice amount }
      subtotal taxes { code amount } total tenders { type last4 amount } }
  }
}`;
const TENDERS = { VISA: "card", MASTERCARD: "card", CASH: "cash", GIFT_CARD: "gift_card" };

const ITEM_PAGE = "https://www.store.example/item/";

/** The department path an item's page shows, top level first. */
function departments(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return Array.from(doc.querySelectorAll("nav.breadcrumb li"))
    .map((li) => li.textContent.trim())
    .filter((name) => name !== "")
    .slice(0, 10);
}

function receipt(item, paths) {
  return {
    id: item.barcode,
    kind: item.channel === "ONLINE" ? "online" : "in_store",
    date: item.date,
    ...(item.time ? { time: item.time } : {}),
    merchant: "Example Store",
    store_id: item.warehouse?.number ?? null,
    store_name: item.warehouse?.name ?? null,
    currency: "CAD",
    lines: item.items.map((line, i) => {
      const path = line.amount.startsWith("-") ? undefined : paths.get(line.itemNumber);
      return {
        line_no: i + 1,
        item_code: line.itemNumber,
        ...(line.upc ? { gtin: line.upc } : {}),
        description: line.description,
        quantity: line.quantity,
        unit_price: line.unitPrice,
        amount: line.amount,
        ...(path ? { department: path[0], department_path: path } : {}),
        ...(line.amount.startsWith("-") ? { kind: "discount", applies_to: i } : {}),
      };
    }),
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
  // What Il Conto has: complete receipts aren't sent again, and the items
  // whose department it has aren't looked up again.
  const known = await ctx.known.receipts("store.example");
  const knownItems = await ctx.known.items("store.example");
  const fresh = items.filter((item) => known.get(item.barcode)?.complete !== true);
  const codes = new Set();
  for (const item of fresh) {
    for (const line of item.items) {
      if (line.amount.startsWith("-")) continue;
      if (knownItems.get(line.itemNumber)?.department === true) continue;
      codes.add(line.itemNumber);
    }
  }
  const paths = new Map();
  for (const code of codes) {
    const page = await ctx.fetch(ITEM_PAGE + encodeURIComponent(code));
    const path = page.ok ? departments(page.text()) : [];
    if (path.length > 0) paths.set(code, path);
  }
  if (fresh.length < items.length) {
    ctx.log(`${items.length - fresh.length} receipts already in Il Conto were skipped`);
  }
  ctx.progress({ done: fresh.length, total: fresh.length });
  if (fresh.length > 0) await ctx.output.receipts(fresh.map((item) => receipt(item, paths)));
});
