# Canada Life benefit claims as reimbursements

Status: accepted by the user 2026-12-19, with all three recommendations: a second source (`ilconto.canada-life-benefits`), Il Conto keeps each claim, no automatic links (proposals confirmed in bulk).
The user: "Canada Life also has a claims page for reimbursements of health related
expenses, we might want to support that too", and "It works the same way as we have
seen with Concur: one payment might be related to multiple transactions, and payments
might not be 100% of the cost."

## What exists

- **Il Conto's reimbursements** (spec `2026-11-29-reimbursable-expenses-design.md`,
  ADR-1111, 1150, 1151, 1241): a split of money out is marked reimbursable by a payer
  (a payee), whole or in part (`POST .../reimbursement-marks/part`); money in is marked
  a repayment from it; `reimbursement_for` links tie one repayment to many expenses;
  an expense the repayment covers that was never imported is an "expense not in Il
  Conto" line on it; the Reimbursements page shows each payer's balance, and Data
  health flags one not at zero after 60 days. The Concur repayments are modelled this
  way today: each expense's claimed part marked, the employer's deposit linked to them.
- **Matching** is a proposal the person confirms, never applied alone: the reports a
  repayment most likely pays (`report_match`, subset sum, 120 days) and deposits that
  look like a repayment (ADR-1300). Both guess from amounts only: Il Conto holds no
  expense report, so it never knows which expense a payment was for.
- **What an adapter can send** (`Output` in `crates/adapter-manifest`, `ImportRecord` in
  `docs/api/openapi.json`): accounts, transactions, investments, receipts, balances,
  statements, grants. Nothing carries a claim or a reimbursement.
- **The adapter** (1.1.2) reads the group RRSP and DPSP through
  `POST https://my.canadalife.com/s/sfsites/aura`, narrowed to four named Apex calls
  (ADR-1009 decision 2).

## What is read, and what is not

Captured from the user's tab (field names only), all through
`POST /identity/s/sfsites/aura`, `aura://ApexActionController/ACTION$execute`:
`MclawClaimHistoryController.getPoliciesDetails`, `getProcesseedClaimList` (sic),
`getInProgressClaimList` (empty today, its shape unknown).

*Seen on the live site (the operator's run of 2026-12-22, 1.0.1):* each row of
`getProcesseedClaimList` (params `{policyId, offset}`, offsets in steps of 15, the whole
history, `{}` past its end) is one service line; `uniqueIndex` is the payment, which
several claims share, so a claim is `uniqueIndex` and its day of service, its rows its
lines, and the payment goes as `payment_number`. Member or provider is read from
`totalPaidToPatient` against `totalPaid`; the codes are numeric ("1" the member).

**Kept**, per claim: `uniqueIndex` with the day of service (the canonical id), `benefitCode` and
`benefitDescription` (drug, dental, paramedical, vision...), `name` when it is the
provider, `serviceDate`, `processeddate`, `status`, `totalSubmittedAmount`,
`totalEligibleAmount`, `totalDeductibleAmount`, `totalPaid`, `totalPaidToPatient`,
`paidToRelationCode` (the member or the provider), `paymentMethodCode` (deposit or
cheque), `paymentNumber`, `paymentStatusCode`, `relationToCustomerCode` (whose claim:
self, spouse, child, as a code). Per service line: date, amounts submitted, eligible,
deductible and paid. Per policy: its type and whether drugs are paid direct.

**Never read or sent**: `patientsName`, `relationToCustomer` (names), `drugName`,
`drugIdentification` (DIN), `serviceDescription` when it names a treatment, `remarks`,
certificate and policy numbers beyond a hash for the account id, and the claim
statement PDFs (`retrieveProcessedClaimDocs`, not declared). The page's own writes
(`SavePDFTransactionData`, `deletePDFDataByTransaction`, ...) stay blocked. Nothing of a
claim is shown in the extension: its panel says "12 claims sent", as for receipts.

**The read-only rules**: the three method names split into get/Policies/Details,
get/Processeed/Claim/List and get/In/Progress/Claim/List, no action word among them
(`ACTION_WORDS`, `STRONG_WORDS`); the body's `method` dispatch value passes for the same
reason, and the path `/identity/s/sfsites/aura` has none. They go in `writes` as a new
entry (another URL than today's) with `aura_actions`
`apex://MclawClaimHistoryController/ACTION$<method>` (with the namespace if the calls
send a non-empty one: to check on a capture). The adapter calls them itself, as
today's, so this is ADR-1009 decision 2, not the page's own read POSTs of ADR-1002
decision 34. A risk to check: the `/identity/` site may have its own `aura.context` and
token, so the session is read from a page under it.

## How a claim maps to Il Conto

A claim is one line of the payer's expense report, Canada Life the payer (a payee,
asked once). Example, synthetic:

```
Claim CL-0001  Paramedical (massage)  provider "Synthetic Clinic"
served 2026-11-03  submitted 120.00  eligible 100.00  deductible 0  paid 80.00
paid to member by deposit 2026-11-10, payment 7001 (with CL-0002 dental 45.00)
```

becomes:

- the card purchase "SYNTHETIC CLINIC -120.00" on 2026-11-03, split in two: **80.00
  reimbursable by Canada Life** (a part, as Concur's), 40.00 the user's own spending,
  both under the purchase's category;
- the deposit "CANADA LIFE +125.00" on 2026-11-10 marked **a repayment from Canada
  Life**, linked to CL-0001's 80.00 and CL-0002's 45.00;
- on the purchase and the deposit, the claim: type, provider, dates, the amounts, and
  "not covered 40.00 (not eligible 20.00, co-insurance 20.00)". The mark's `set_by` is
  the claim, so a person's mark still wins and a re-import changes only its own.

## Matching the purchase and the deposit

- **The purchase**: money out on a card or account of the claim's person, served day
  to 3 days after, amount the submitted total, payee or MCC a health provider (5912,
  8011, 8021, 8041, 8042, 8043, 8049, 8099), the provider's name when kept. One match
  is proposed, several asked, none leaves the claim's paid part as an expense not in
  Il Conto on its payment (paid cash, or a card not imported).
- **Drugs paid direct** (`paidTo` the provider, `hasPayDirectDrugs`): the pharmacy was
  paid by Canada Life, the card shows only the co-pay (submitted less paid). That is
  matched as the purchase, nothing is reimbursable, no deposit is looked for.
- **The deposit**: the claims sharing a `paymentNumber` paid to the member are one
  payment; its amount is the sum of their `totalPaidToPatient`, so the match is by
  amount, not a guess: money in from 0 to 5 business days after `processeddate` for a
  deposit, up to 90 days for a cheque. Once a claim is linked this way, Il Conto knows
  which expense the payment was for, which `report_match` can only guess.
- Proposals, confirmed in bulk on the payer's page, as ADR-1150's links are. *(Q3)*

## Pending and refused

- **In progress**: the submitted amount marked reimbursable by Canada Life, shown
  "Claimed, not yet paid" on the payer's page. When the claim comes back processed the
  part becomes the paid amount and the rest returns to the user's own spending.
- **Refused or not covered**: the unpaid part is never marked, so it stays spending;
  the claim keeps why in Canada Life's own terms (not eligible, deductible,
  co-insurance, refused), without remarks. A claim refused in full marks nothing and
  is listed under "Refused" on the payer's page.
- The zero check holds: owed is what was paid or is pending, never what was refused.

## Same adapter or a second source

**Recommended: a second source, `ilconto.canada-life-benefits`**, beside the
retirement one, as TD has EasyWeb and WebBroker:

- health claims are more sensitive than fund units: the person approves them on their
  own, and someone with Canada Life retirement but no wish to share claims is never
  asked, nor the reverse (many have one without the other);
- its hosts' path, calls and outputs are its own, and each versions alone;
- one sign-in still serves both: Update all runs them in the same session.

The other way (1.2.0 of the same adapter, a new output, the new write, approved again
on update) is less to maintain but couples the two. *(Q1)*

## What Il Conto must add

Exists: marks whole and in part, links, expenses not in Il Conto, balance and zero
check, the payer's page, bulk proposals with undo, payees, MCCs.

New:
1. **Output `claims` and a `ClaimRecord` schema** (openapi, the vendored runtime, the
   adapters' bundles), an ADR and the export's format version. Il Conto's spec said
   "no claim batches": a claim is an imported report line, not a person's batch. *(Q2)*
2. **Storage**: `reimbursement_claims` (claim, its lines, its payment, status, the
   person by relation code), owned by core's reimbursements; re-import by canonical id
   updates status and amounts.
3. **Matching**: the purchase and the payment proposals above, set by `claim`.
4. **API**: the claims of a payer, a transaction's claim, confirming proposals.
5. **UI**: the claim on the transaction's reimbursement panel; "Claimed, not yet paid"
   and "Refused" on the payer's page; strings in every complete language.

Later, not in this: the unreimbursed part as a Canadian medical expense in the tax
module (§7.7), and health spending account balances.

## Build order

1. Confirm the three questions; capture an in-progress claim's shape from the user.
2. Il Conto: ADR, `ClaimRecord`, output `claims`, storage, import (no matching yet).
3. Extension: the benefits adapter against synthetic pages, outputs only kept fields.
4. Il Conto: purchase and payment proposals, pay-direct drugs, the UI.
5. Pending and refused on the payer's page; then a run on the user's account.

## Questions for the user

1. **A second source for benefits, beside retirement?** Recommended: yes, so health
   claims are approved apart.
2. **Il Conto keeps each claim (type, provider, amounts, payment), not only the marks
   they make?** Recommended: yes; without it a re-import can't follow a pending claim
   to paid, and the purchase can't say what wasn't covered.
3. **Proposals only, or link by itself when the payment number's sum meets one
   deposit exactly?** Recommended: proposals, confirmed in bulk, as Il Conto does for
   every link today.
