// SPDX-License-Identifier: AGPL-3.0-or-later
// Eurorisparmio – Fondo Pensione, an Italian pension fund run on Previnet's
// "Horizon" member portal (funds.previnet.it/w-horizon-eurorisp): the
// member's position (units of each sub-fund, "comparto") and every
// operation, read from the JSON API the portal's own pages use. The API
// takes the session cookies of the signed-in page, nothing else.
//
// Other funds on Previnet's portal differ by their path's fund code
// (`eurorisp` here): an adapter for another fund is a copy with its code.
//
// An operation becomes, per sub-fund it moved:
// - a contribution (CT): the units bought with each movement's net amount;
//   the contribution coming in as cash (`cash_contribution`, one per payer:
//   TFR, the member's, the employer's, named in the words Italy's country
//   pack reads, so only the member's and the employer's count against the
//   deduction cap; together the operation's gross, what the member's
//   statement counts as paid in); and
//   what it didn't invest, the fund's fees and dues, as `cash_fee`, so the
//   cash nets to zero, as Canada Life's plans;
// - a fee deduction (PS): the units sold to pay it and the fee (`cash_fee`).
// Any other kind of operation is left out and fails the account, so a
// history that doesn't add up is never shown as complete.

const SOURCE = "previnet";
const INSTITUTION = "Eurorisparmio – Fondo Pensione";
const FUND = "eurorisp";
const API = `https://funds.previnet.it/w-horizon-service-${FUND}-iscritto/rs/iscritto`;
const CURRENCY = "EUR";
// What the provider calls the account's tax wrapper: Il Conto resolves it
// when the account is mapped (ADR-0863).
const REGISTERED = "Fondo pensione";
const DONE = "COMPLETATA_VALUE";
// Who paid a contribution, and the words Italy's pack reads for each.
const PAYERS = [
  ["Tfr", { id: "tfr", name: "TFR", words: "TFR" }],
  ["Aderente", { id: "member", name: "member", words: "Contributo aderente" }],
  ["Azienda", { id: "employer", name: "employer", words: "Contributo datore di lavoro" }],
  ["Indefinito", { id: "unassigned", name: "unassigned", words: "Contributo non attribuito" }],
];
const SOURCES = [
  ["Tfr", "TFR"],
  ["Azienda", "employer"],
  ["Aderente", "member"],
  ["Indefinito", "unassigned"],
  ["Indef", "unassigned"],
];

class SignedOut extends Error {}

/**
 * The day of a Previnet timestamp: midnight in Italy, which is 22:00 or
 * 23:00 UTC the day before; noon UTC of the same instant's day is safe.
 */
function day(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  return new Date(ms + 12 * 3600 * 1000).toISOString().slice(0, 10);
}

const cents = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) : 0);
const money = (c) => (c / 100).toFixed(2);
const fixed = (v, places) => Number(v).toFixed(places);
const sum = (o, prefix, names) => names.reduce((s, n) => s + cents(o[`${prefix}${n}`]), 0);
const AMOUNT_KEYS = ["Azienda", "Aderente", "Tfr"];

/** GET `path` of the member API with the page's cookies; answers its JSON. */
async function api(ctx, path) {
  const response = await ctx.fetch(`${API}/${path}`, {
    headers: { accept: "application/json, text/plain, */*" },
  });
  if (response.status === 401 || response.status === 403) throw new SignedOut("Previnet refused the session");
  const text = response.text();
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  if (/^\s*</.test(text)) throw new SignedOut("Previnet answered with its sign-in page");
  return JSON.parse(text);
}

/** Who paid a contribution, from its amounts by source: "TFR", "employer and member". */
function payers(o) {
  const named = [];
  for (const [key, name] of SOURCES) if (cents(o[`imp${key}`]) !== 0 && !named.includes(name)) named.push(name);
  return named.join(" and ");
}

/** The units a movement moved, unsigned, over its sources. */
function units(m) {
  return Math.abs(["Azienda", "Tfr", "Aderente", "Indef"].reduce((s, k) => s + (Number(m[`numQuote${k}`]) || 0), 0));
}

/** The value of a movement's units at their price, in cents. */
const unitsValue = (m) => Math.round(units(m) * (typeof m.impValoreQuota === "number" ? m.impValoreQuota : 0) * 100);

/** A fee deduction's share of its operation's fee for movement `m`, in cents. */
function feeOf(o, m, movements) {
  const total = sum(o, "impSpese", [...AMOUNT_KEYS, "Indefinito"]);
  if (total === 0) return sum(m, "impSpese", [...AMOUNT_KEYS, "Indef"]) || unitsValue(m);
  if (movements.length === 1) return total;
  const values = movements.map(unitsValue);
  const all = values.reduce((a, b) => a + b, 0);
  const at = movements.indexOf(m);
  if (all === 0) return at === movements.length - 1 ? total - Math.round(total / movements.length) * (movements.length - 1) : Math.round(total / movements.length);
  const shares = values.map((v) => Math.round((total * v) / all));
  return at === movements.length - 1 ? total - shares.slice(0, -1).reduce((a, b) => a + b, 0) : shares[at];
}

/** Import records of one operation: per movement its units, per operation the cash with them. */
function records(o, account, names, problems) {
  const out = { investments: [], transactions: [] };
  const date = day(o.dataValuta) ?? day(o.dataOperazioneEff);
  const common = {
    date,
    account_id: account.account_id,
    currency: o.codDivisa || CURRENCY,
    status: "posted",
    institution_name: INSTITUTION,
    source: SOURCE,
    registered_type: REGISTERED,
  };
  const base = `previnet_${o.idOperazione}`;
  const movements = o.listaMovimenti ?? [];
  const what = [...new Set(movements.map((m) => names.get(m.codProdotto) ?? m.denProdotto ?? m.codProdotto))].join(", ");
  let moved = 0;
  for (const m of movements) {
    const security = { name: names.get(m.codProdotto) ?? m.denProdotto ?? m.codProdotto, asset_kind: "mutual_fund" };
    const quantity = fixed(units(m), 4);
    const price = typeof m.impValoreQuota === "number" ? String(m.impValoreQuota) : null;
    if (o.tipoOperazione === "CT") {
      const net = sum(m, "impNetto", [...AMOUNT_KEYS, "Indef"]);
      moved += net;
      out.investments.push({ ...common, canonical_id: `${base}_${m.idMovimento}`, activity_type: "buy", amount: money(-net), description: `Contribution (${payers(o) || "unassigned"}): ${security.name}`, investment: { kind: "buy", security, quantity, price } });
    } else {
      // PS: the fee is paid by selling units. Previnet keeps the fee on the
      // operation, not its movements: each movement's share of it by the
      // value of its units (the last takes what rounding leaves), else the
      // movement's own fee, else its units at their price.
      const fee = feeOf(o, m, movements);
      moved += fee;
      out.investments.push({ ...common, canonical_id: `${base}_${m.idMovimento}`, activity_type: "sell", amount: money(fee), description: `Units sold to pay the fund's fees: ${security.name}`, investment: { kind: "sell", security, quantity, price } });
    }
  }
  if (o.tipoOperazione === "CT") {
    // The operation's gross is what the member's statement counts as paid
    // in; what it didn't invest went to the fund's fees and dues.
    const gross = sum(o, "imp", [...AMOUNT_KEYS, "Indefinito"]);
    const kept = gross - moved;
    if (kept < 0) problems.push(`a contribution invested more than was paid in (operation ${o.idOperazione})`);
    // One record per payer, named as Italy's pack names them (ADR-1044), so
    // the member's and the employer's count against the deduction cap and
    // TFR never does.
    for (const [key, payer] of PAYERS) {
      const amount = cents(o[`imp${key}`]);
      if (amount !== 0) out.transactions.push({ ...common, canonical_id: `${base}_cash_${payer.id}`, activity_type: "cash_contribution", amount: money(amount), description: `${payer.words} (${payer.name}) to ${what}` });
    }
    if (kept > 0) out.transactions.push({ ...common, canonical_id: `${base}_fee`, activity_type: "cash_fee", amount: money(-kept), description: `Fees and dues taken from a contribution to ${what}` });
  } else {
    out.transactions.push({ ...common, canonical_id: `${base}_fee`, activity_type: "cash_fee", amount: money(-moved), description: `The fund's fees (${what})` });
  }
  return out;
}

defineAdapter(async (ctx) => {
  try {
    const position = await api(ctx, "posizione");
    const operations = await api(ctx, "operazioni");
    if (!Array.isArray(position) || !Array.isArray(operations)) throw new SignedOut("Previnet answered without the member's position");
    const membership = operations.find((o) => o.idIscrizione != null)?.idIscrizione;
    const account = {
      account_id: membership == null ? FUND : `${FUND}-${membership}`,
      institution_name: INSTITUTION,
      source: SOURCE,
      name: INSTITUTION,
      currency: CURRENCY,
      kind: "investment",
    };
    await ctx.output.accounts([account]);
    // Each sub-fund by its product code, named as the position names it.
    const names = new Map(position.filter((p) => p.codProdotto).map((p) => [p.codProdotto, p.comparto || p.codProdotto]));
    const problems = [];
    const investments = [];
    const transactions = [];
    const net = new Map();
    let skipped = 0;
    let pending = 0;
    for (const o of operations) {
      if (o.statoOperazione !== DONE) {
        pending += 1;
        continue;
      }
      if (o.tipoOperazione !== "CT" && o.tipoOperazione !== "PS") {
        skipped += 1;
        continue;
      }
      const date = day(o.dataValuta) ?? day(o.dataOperazioneEff);
      for (const m of o.listaMovimenti ?? []) {
        const signed = (o.tipoOperazione === "CT" ? 1 : -1) * units(m);
        net.set(m.codProdotto, (net.get(m.codProdotto) ?? 0) + signed);
      }
      if (ctx.since && date !== null && date < ctx.since) continue;
      const out = records(o, account, names, problems);
      investments.push(...out.investments);
      transactions.push(...out.transactions);
    }
    if (investments.length > 0) await ctx.output.investments(investments);
    if (transactions.length > 0) await ctx.output.transactions(transactions);
    const positions = position.map((p) => ({
      security: { name: p.comparto || p.codProdotto, asset_kind: "mutual_fund" },
      quantity: fixed(p.quote ?? 0, 4),
      price: typeof p.valoreQuota === "number" ? String(p.valoreQuota) : null,
      value: money(cents(p.controvalore)),
    }));
    const valued = position.map((p) => day(p.dataValoreQuota)).filter(Boolean).sort().at(-1) ?? new Date().toISOString().slice(0, 10);
    await ctx.output.balances({ institution_name: INSTITUTION, account_id: account.account_id, source: SOURCE, date: valued, amount: "0.00", currency: CURRENCY, positions });
    if (skipped > 0) problems.push(`${skipped === 1 ? "an operation" : `${skipped} operations`} of a kind it doesn't read yet, left out`);
    // The units bought less those sold are what it holds (none still pending).
    if (skipped === 0 && pending === 0 && position.some((p) => Math.abs((net.get(p.codProdotto) ?? 0) - Number(p.quote ?? 0)) > 0.0005)) {
      problems.push("the units held in a sub-fund don't match the units bought and sold");
    }
    ctx.log(`${account.name}: ${investments.length} activities${pending ? `, ${pending} not yet valued left for a later run` : ""}`);
    if (problems.length > 0) ctx.accountFailed(account.account_id, [...new Set(problems)].join("; "));
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else throw error;
  }
});
