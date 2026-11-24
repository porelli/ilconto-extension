# Il Conto

**Il Conto browser extension: export your banks, investments and receipts to Il Conto.**

The extension reads your accounts, transactions, holdings, equity grants and store receipts
from the sites you are signed in to, with your own session, and sends them to your Il Conto or
saves them as files Il Conto imports: bank CSV, investment CSV, grants CSV and
`ilconto.receipts` v1 JSON. It reads the sites' own data; it never types, clicks or submits a
form on a site for you.

Supported today: Wealthsimple, TD EasyWeb, TD WebBroker, BMO, Tangerine, Canadian Tire Bank,
Canada Life (Canada); ubank, CommBank, ING, Vanguard, AustralianSuper (Australia); Morgan
Stanley at Work, Fidelity NetBenefits (United States); Costco and the Loblaw (PC Express)
banners (receipts).

## Build and load

```sh
npm ci                    # the dev dependencies the build and tests use
scripts/build.sh          # dist/firefox and dist/chrome
```

- Firefox: `about:debugging` › This Firefox › Load Temporary Add-on › `dist/firefox/manifest.json`.
- Chrome: `chrome://extensions` › Developer mode › Load unpacked › `dist/chrome`.

## Tests

```sh
npm test                  # node --test, Node 22 or later
npm run coverage          # the same, with the gate: 100% of the runner's and its scripts' lines
npm run lint              # ESLint on the runner and its tooling
npm run test:browser      # Chromium (npx playwright-core install chromium) and Firefox
ILCONTO_BIN=<Il Conto's release binary> npm run test:browser   # also exports to a real Il Conto
npm run check:pin         # Il Conto's pinned files are as vendor/ilconto/PIN.json pins them
```

Tests use synthetic fixtures only. Never commit real statements, exports, page captures or
tokens: `.playwright-mcp/`, `.superpowers/` and `dist/` stay ignored, and a test fails if a
data file is tracked (Il Conto's synthetic fixtures in `tests/fixtures/ilconto/` only as
`PIN.json` pins them). CI (`.github/workflows/ci.yml`) runs all of these and builds both
manifests.

## Adapters

Il Conto's adapters run in the extension under the guard its design asks for
([docs/adr/1002-the-runner-in-the-extension.md](docs/adr/1002-the-runner-in-the-extension.md)):
bundled ones from `adapters/`, recipes from Il Conto's catalogue, and local adapters you add
on the adapters page (the ⚙ in the panel), once you approved the domains each may reach,
which run as user scripts once you allow them (Chrome asks once; the page shows how). A run
works in a tab of its own, closed when it ends, and its notice lists what the guard blocked.
The toolbar button opens the panel and pauses the extension on a site or everywhere, so you
can use a supported site without it. Il Conto's runtime is pinned in `vendor/ilconto/`:
`ILCONTO_REPO=<Il Conto checkout> node scripts/pin-ilconto.mjs --rev <commit>` moves the pin,
`--check` compares it with that commit.

## Export all and Export to Il Conto

The export page (Export all, in the toolbar popup and the panel) keeps your sources: the
adapters to export, each with the page its export starts on. Export all runs them one after
the other, each in a tab of its own, and says per source what it read, or that the site signed
you out (Sign in opens it for you; then Export again). Export to Il Conto sends what each read
to your Il Conto, once you connected the extension there (Connect shows a code to approve on
your Il Conto; it may only import, `import:write`): rows and balances wait for you in Il
Conto's import review and account mapping, with the adapter that read them. Save files saves
the files instead, or as well; each source remembers when it last reached Il Conto and files,
and its next export starts a week before the earlier of the two you chose
([docs/adr/1005-export-all-and-export-to-il-conto.md](docs/adr/1005-export-all-and-export-to-il-conto.md)).

## Design

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): what each file does.
- The extension's decisions are Il Conto's ADRs (one sequence for both repositories, the
  extension's from ADR-1001), with the design in Il Conto's
  `docs/superpowers/specs/2026-11-23-bank-adapters-design.md`.

## Licence

The Il Conto extension is free software, licensed under the
[GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`), as Il Conto
is. Contributions are signed off (`git commit -s`).

`lib/pdf.min.js` and `lib/pdf.worker.min.js` are [pdf.js](https://github.com/mozilla/pdf.js)
3.11.174, Copyright Mozilla Foundation, Apache-2.0 ([lib/LICENSE-pdf.js.txt](lib/LICENSE-pdf.js.txt)).
