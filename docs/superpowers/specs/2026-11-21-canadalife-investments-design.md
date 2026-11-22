# Canada Life (group RRSP/DPSP) + investment CSV format — design

## Intent

Export Canada Life group plans (my.canadalife.com) with full history into a
**separate investment CSV format** that IlConto's investment-activities
importer reads (user decision 2026-11-21: different CSV formats per kind of
account; investments become IlConto investment activities, valued from
holdings snapshots). Same format later for Vanguard AU, AustralianSuper and
TD WebBroker.

## Investment CSV format (extension side)

`<bankId>_investments_<suffix>.csv`, header:
`Date,Type,Symbol,ISIN,Name,Quantity,Price,Amount,Fee,Currency,External ID,Account`
- `Type`: `buy` | `sell` | `dividend` | `interest` | `fee` | `holding`.
- `holding` rows: positions at `Date` (Quantity, Price, Amount = market value).
- `External ID`: stable per row; `Account`: the plan label.
- Pending IlConto patch (requested from the ilconto session): External ID
  column, name-only securities, Account column, holding rows. Header names
  follow its reply.

Mechanics: a bank client may declare `csvFormat: 'investment'`; its records
carry `date` (ISO, for range filtering), `account_id` (panel account id, for
status/range, not written) and the columns above in camel case.
`BE.recordsToCsv(records, format)` picks the header; `download-csv` uses the
client's format and names the file `_investments_`.

## Canada Life (recon 2026-11-21)

Salesforce Aura Apex actions (`/s/sfsites/aura`), needing the app's own
`aura.context` and `aura.token`; `$A.getToken()` is locked, so a page-world
script (`content/canadalife-page.js`) records them from the app's own
`XMLHttpRequest` bodies and performs our calls with them (they are never
posted back).
- Plans: `MclawGrsaActivityPlansController.getBasicUserData` →
  `adminSystemId`; `getPlanSelectionScreenData` → plans (`EnglishShortName`
  RRSP/DPSP, `LongNameEnglish`, `agreementId`, `EnrollmentDate`,
  `StatusCode`).
- Activity: `getActivityReportByPlanCode {agreementId, startDate, endDate}`,
  range ≤ 1 year → `Summary` (opening "Value of this plan on <start>",
  contributions, market change, closing total), `Activities[]` (Date,
  Activity, Amount, Units, InterestRateOrUnitPrice,
  InvestmentVehicleAndAccountLongName "<fund>-<sub-account>"), `Breakdown`
  (per fund Units, CurrentPrice, CurrentValue at `endDate`).
- History from enrolment (2022-08-17); verified: windows chain and
  activities sum to the contributions line.

## Design

- Accounts: one per active plan; `id = exportKey = agreementId`; name
  `<EnglishShortName> — <LongNameEnglish>` title-cased; currency CAD.
- Windows: from `max(range.from, enrolment)` to `range.to || today`, cut into
  ≤ 1-year windows (start + 1 year − 1 day).
- Rows: `New contribution` → `buy`; `… (reversed)` → `sell`; other activity
  text → kept as Type text and logged once (account `partial`) so new kinds
  surface. Name = fund (text before the last `-`), Account = plan label +
  sub-account. Quantity/Price/Amount absolute values.
- Holdings: from the last window's Breakdown when the range reaches today,
  one `holding` row per fund dated that window's end.
- Checks (any range): per window, sum of activity amounts = the summary's
  contribution line(s); across windows, opening = previous total; first
  window from enrolment opens at 0. A failure → `partial`.
- External IDs: `cl_<plan>_<yyyymmdd>_<type>_<cents>_<units×10⁴>` + `_2`
  repeats; holdings `cl_<plan>_holding_<yyyymmdd>_<fund slug>`.
- Errors: no captured context within 15 s → fatal "Canada Life: open any
  page of the site (or click a menu) so the extension can join the session,
  then try again."; HTML/invalid-session responses → fatal session error.
- Wiring: host `https://my.canadalife.com/*`, `detectBank`
  `my.canadalife.com → canadalife`, directory entry supported.

## Approaches

1. **Aura actions via the page's captured context (chosen)**.
2. Statement PDFs: 8 documents only; no units/prices; no gain.
3. Activity report UI scraping: same data, more fragile.

## Constraints

Never call `MclawAuthProviderInfo.getAuthProviderInfo` (returns OAuth
secrets). Never log tokens, context, names or amounts beyond counts.
