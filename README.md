# Il Conto

Load dist/chrome or dist/firefox, never this folder; build with npm ci && scripts/build.sh.

**Il Conto's browser extension: bring your banks, investments and store receipts into
[Il Conto](#about-il-conto), from the sites you are already signed in to.**

[![Licence: AGPL-3.0-or-later](https://img.shields.io/badge/licence-AGPL--3.0--or--later-blue.svg)](LICENSE)
[![CI](https://github.com/porelli/ilconto-extension/actions/workflows/ci.yml/badge.svg)](https://github.com/porelli/ilconto-extension/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/porelli/ilconto-extension)](https://github.com/porelli/ilconto-extension/releases/latest)

The extension, for Chrome and Firefox, reads your accounts, transactions, balances,
holdings, equity grants and receipts from the sites you are signed in to, with your own
session. It sends them to your Il Conto, or saves them as files Il Conto imports (bank CSV,
investment CSV, grants CSV and `ilconto.receipts` v1 JSON). It reads the sites' own data:
it never types, clicks or submits a form on a site for you.

## Privacy

- **No password.** The extension never asks for your bank password. You sign in to the
  site yourself, and it reads with that session.
- **Only the domains it lists.** Each site script (what reads a bank's or store's site) has a plain-text list of the domains it may
  reach and why. Everything else is blocked for the whole run, and you see what was
  contacted, what wasn't and what was blocked. An update that asks for more waits for your
  approval.
- **Only to you.** What it reads goes to your own Il Conto (a connection that may only
  import) or to files on your computer. Nothing goes to the project or anyone else.
- **No telemetry.** Nothing is counted. "Works for me" on a site script opens a prefilled
  issue only when you press it ([ADR-1184](docs/adr/1184-works-for-me-instead-of-telemetry.md)).
- **AI only if you turn it on.** Building or repairing a site script with AI is off by default
  and uses your Il Conto's model; the extension holds no key. Only a masked outline of the
  page (digits as 9, letters as a) and request names go to it, never values, and you see
  each step before it is sent.
- **A pause.** One switch stops the extension on a site, or everywhere, so you can use a
  supported site without it.

How the guard works is in [ADR-1002](docs/adr/1002-the-runner-in-the-extension.md).

## Supported sites

28 site scripts, each in [Il Conto's signed catalogue](https://porelli.github.io/ilconto-extension/):

| Country | Banks and cards | Investments, pensions and stock plans | Stores (receipts) |
|---|---|---|---|
| Canada | BMO, CTFS (Canadian Tire), Tangerine, TD EasyWeb | Canada Life (group plans, and benefit claims as a source of their own), TD WebBroker, Wealthsimple | Amazon.ca, Costco, Loblaw (PC Express) |
| Australia | CommBank, ING, ubank | AustralianSuper, Selfwealth, Vanguard | Amazon.com.au |
| United States | | Fidelity NetBenefits, Morgan Stanley at Work | Amazon.com |
| Luxembourg | BIL | | |
| Italy | | Eurorisparmio (Previnet) | Amazon.it |
| Germany | | | Amazon.de |
| France | | | Amazon.fr |
| Several | | Bitstamp (crypto) | AliExpress |

You can also add site scripts from someone else's signed repository (marked "Not reviewed by
Il Conto"), or your own local ones.

## Install

The extension isn't in the Chrome Web Store or on addons.mozilla.org yet. Each
[release](https://github.com/porelli/ilconto-extension/releases/latest) attaches both builds
as zips, with their `SHA256SUMS` (`sha256sum -c SHA256SUMS --ignore-missing` checks a
download).

**Chrome, Edge and Brave:**

1. Unzip `ilconto-extension-chrome-<version>.zip` into a folder you keep.
2. Open `chrome://extensions` (`edge://extensions` in Edge) and turn on Developer mode.
3. Choose Load unpacked and pick the folder. To update, unzip the next release over it and
   reload the extension there.

**Firefox:**

1. Open `about:debugging`, then This Firefox.
2. Choose Load Temporary Add-on.
3. Pick `ilconto-extension-firefox-<version>.zip`. Firefox removes a temporary add-on when
   it restarts: load it again after each restart, until a release is signed by Mozilla.

Il Conto's book has the same steps, and what an Il Conto's operator sets to link store pages
instead: [Installing the browser extension](https://github.com/porelli/ilconto/blob/main/docs/book/src/getting-started/extension.md).

To build it yourself (Node.js 22 or later):

```sh
npm ci
scripts/build.sh          # dist/chrome and dist/firefox
```

Then load `dist/chrome` or `dist/firefox/manifest.json` as above. The repository's root has
no manifest on purpose, so a browser refuses to load unbuilt code. Each build shows
"Build <version> · <commit> · <date>" in Settings › For developers and on the developer pages.

## With Il Conto

1. In Settings (the side panel's ⚙, or its chip; the sidebar's in Firefox), connect your Il Conto. Connect shows a
   code that you approve in Il Conto. The connection may only import (`import:write`).
2. Add your sources: "Add sources" (in the panel and in Settings) lists every site script by country and type, and ticks the
   ones you seem to use.
3. "Export all" runs each source in a tab of its own, one after the other. A site that
   signed you out waits for you to sign in again.
4. Rows and balances wait in Il Conto's import review and account mapping. Receipts wait in
   your Inbox.

Each browser you connect is listed in Il Conto under Sources › Use the extension, and can be
disconnected there on its own. Without an Il Conto, "Save files" saves the same data as
files.

## Contributing an adapter

An adapter (a site script, as the extension calls it to its users) is a folder
`adapters/<name>/`: its manifest `adapter.json` (id `ilconto.<name>`, the domains it may
reach and why), `adapter.js`, and synthetic pages in `pages/` with the run they should give
(`harness.json`, `expected.json`).
[ADR-1003](docs/adr/1003-the-adapters-ported.md) describes the format.

- **Submit to Il Conto.** Build or repair an adapter with the extension, publish it, then
  "Submit to Il Conto" on the publishing page opens a pull request here for you
  ([ADR-1183](docs/adr/1183-submitting-an-adapter-to-il-contos-catalogue.md)). Submissions
  are open.
- **By hand.** Fork, add the folder, run the checks below, and open a pull request.

Every pull request runs CI; one that adds an adapter also gets a `submission` job that scans
its files. Maintainers review it with [docs/submission-review.md](docs/submission-review.md).
Rules:

- **Synthetic data only.** Never commit real statements, exports, page captures or tokens.
  Every token in an adapter's pages is marked `SYNTHETIC`; a test fails if a data file is
  tracked.
- **Read only.** An adapter reads; it doesn't move money or change a setting.
- **Sign off** each commit (`git commit -s`) under the
  [Developer Certificate of Origin](https://developercertificate.org/).

```sh
npm test                  # node --test
npm run coverage          # 100% of the runner's, its scripts' and the adapters' lines
npm run lint              # ESLint
npm run test:browser      # Chromium and Firefox (npx playwright-core install chromium)
npm run check:pin         # the pinned Il Conto runtime matches vendor/ilconto/PIN.json
```

`ILCONTO_BIN=<Il Conto's release binary>` makes `npm test` and `npm run test:browser` also
export to a real Il Conto.

## Languages

English, French, Italian, German, Spanish and Brazilian Portuguese, in
`_locales/<lang>/messages.json`. Strings nobody has reviewed yet are listed in
`_locales/<lang>/_unreviewed.json`. To add a language, add its file, then run
`node scripts/build-locales.mjs --format` and `npm test`;
`node scripts/build-locales.mjs --missing <lang>` lists what it still lacks.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): what each file does.
- [docs/adr/](docs/adr/): the extension's decisions. They share one numbering with Il
  Conto's ADRs, from ADR-1001.
- [docs/usage.md](docs/usage.md): the popup, the side panel, the Site scripts page, publishing
  and repositories, in detail.
- [docs/maintainers.md](docs/maintainers.md): releasing and publishing the catalogue.

## About Il Conto

Il Conto is the self-hosted, open-source personal finance app this extension feeds:
households, budgets, receipts down to the line, investments and the things you own, on
your own server, with no telemetry. The design of its adapters is in Il Conto's
`docs/superpowers/specs/2026-11-23-bank-adapters-design.md`. Il Conto itself keeps no real
bank's or store's adapter: they all live here.

## Licence

The Il Conto extension is free software under the
[GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`), as Il
Conto is.

`lib/pdf.min.js` and `lib/pdf.worker.min.js` are [pdf.js](https://github.com/mozilla/pdf.js)
3.11.174, Copyright Mozilla Foundation, Apache-2.0
([lib/LICENSE-pdf.js.txt](lib/LICENSE-pdf.js.txt)).
