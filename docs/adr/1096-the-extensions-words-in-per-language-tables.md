# ADR-1096: The extension's words in per-language tables

- Status: Accepted
- Date: 2026-11-29
- Decided with the user on 2026-11-29, in place of design A of the usability assessment
  (`docs/usability/2026-11-29-extension-usability-assessment.md`, "The extension in French,
  everywhere")
- Amends ADR-1002 (the runner in the extension: its pages and the background's messages) and
  ADR-1041 (the shared source pages, whose own French lines stay Il Conto's)
- Kept in the extension's repository until Il Conto's `docs/adr` takes it (one sequence for
  both repositories)

## Context

The usability assessment of 2026-11-29 found the extension's own words English in a French
browser (finding 16): only the shared source pages' lines (Il Conto's `@ilconto/source-pages`),
"Export this site", the stale-build notice and a few lines of the sources page spoke French,
each from a table of its own inside its script (`WORDS`, `STALE`). Design A proposed to
translate everything into French. The user chose instead (2026-11-29) to "prepare the instance
to support separate language strings": the words in one place per language, so that adding a
language is adding a file, without translating everything now.

## Decision

Decided with the user on 2026-11-29; the format and the mechanism are the designer's call.

1. **One table per language, in the browsers' own format.** Every word the extension itself
   shows lives in `_locales/<lang>/messages.json` (each key's `message`, an optional
   `description`, and `placeholders`), the format of `chrome.i18n` and `browser.i18n`. The
   manifests take their description and titles from it (`__MSG_ext_description__`,
   `__MSG_ext_title__`, `default_locale` English), which the browsers word themselves.
2. **The pages and the background look words up themselves** (`runner/i18n.js`,
   `IlContoI18n`), not through `chrome.i18n.getMessage`: the browsers' lookup follows the
   browser's interface language, which the shared source pages don't (they follow
   `navigator.language`), and can't be switched in a test. The lookup takes the page's
   language as the shared pages take theirs (the browser's, its region dropped: `fr-CA` is
   French), and says a key that language's table lacks in English, marking the element's
   `lang` English (WCAG 3.1.2). The build (`scripts/build-locales.mjs`, run by
   `scripts/build.sh`) copies `_locales` and gathers every table into `runner/locales.js`, which
   each page and the background load before `runner/i18n.js` (a page or a service worker can't
   read a JSON file as it loads). Adding a language is adding its `messages.json`: nothing else
   names the languages.
3. **Placeholders and plurals.** A placeholder is written `$name$`, as the browsers' tables
   write them, filled by name; the tables' `placeholders` blocks are made from the English
   message by `node scripts/build-locales.mjs --format` (a translator writes only `message` and
   `description`), which also sorts the keys: the one form a test holds each file to. A plural
   is a key per plural category (`<key>_one`, `<key>_other`, and any other a language has),
   chosen by `Intl.PluralRules`.
4. **The background sends codes, not words.** An error the background answers carries its
   logic code (`code`, unchanged), an English `message` for logs, and its words' key and values
   (`word`, `params`: `IlContoI18n.fail`); a line it sends for a page to show (a run's notice,
   an export's detail, what Il Conto did, why it wasn't sent) is a coded message (`{ word,
   params }`, `IlContoI18n.coded`), whose values may be coded too. Each page words them in its
   own language (`t.word`). What an adapter or a site says itself is passed as a value, as it
   is.
5. **Static pages keep no words of their own.** An element's words are its `data-i18n` key
   (`data-i18n-title`, `-aria-label`, `-placeholder` for attributes), filled as the page loads
   (`IlContoI18n.localize`).
6. **The check** (`tests/runner-i18n.test.mjs`): every key the code, the pages and the
   manifests use has English words, and every English key is used; no table has a key English
   lacks, or a placeholder its English message doesn't use; each file is in its one form. For
   the check to see every key, a key is always written whole, as a literal (a table of whole
   keys where one is chosen at run time, never one put together from parts), which the check
   also enforces. In Node (the unit tests) a key with no English words throws, so a lookup the
   tests reach can't be missing one; in a page it says its key.
7. **French as it was, the rest later.** The French the extension had (the popup's "Update
   all…", "Export this site", the stale notice, the sources page's lines that say what to do
   next) moved into `_locales/fr/messages.json`; the words moved or added for the popup (its
   run card and notice too), the pause, "Export this site", the sources page, the waiting
   updates, the Network report and the background's run lines and errors a person meets are
   given in French too. English only for now: the adapters, Details and catalogue pages, the
   side panel's header links, theme and empty Network lines, and the errors only an adapter's
   author meets (an undeclared capability, header or output): 366 of 715 keys on
   2026-11-29. `node scripts/build-locales.mjs --missing fr` lists them.

## Consequences

- A translator adds `_locales/<lang>/messages.json` with the keys they translate, runs
  `node scripts/build-locales.mjs --format` and the tests; the extension speaks that language
  wherever the table has a key, English elsewhere. The shared source pages' lines stay in the
  languages Il Conto's `@ilconto/source-pages` speaks (English and French today), beside them.
- A word changed in English is changed in one place; a key removed from the code fails the
  check until it is removed from the tables.
- The background's messages no longer carry the page's words, so a page in French words them
  in French even though the background has no language of its own.

## Amendment, 2026-12-05: six languages, and their drafts

The user, 2026-12-04: the app and the extension in Italian, German, Spanish and Portuguese,
beside English and French (Il Conto's ADR-1292; this is its branch 3b, the extension's words).

1. **Every key in six languages.** `_locales` has `en`, `fr`, `it`, `de`, `es` and `pt`
   (Brazilian Portuguese, as Il Conto's `pt`: Chrome falls back from `pt_BR` and `pt_PT` to
   `pt`, and the lookup takes `pt-BR` and `pt-PT` as `pt`). French gained the 366 keys decision 7
   left English. The four new languages were written from Il Conto's glossaries
   (`docs/i18n/<lang>-glossary.md`) and its French, without machine translation.
2. **The check holds every language to every key.** `COMPLETE` in `scripts/build-locales.mjs`
   names the languages that have every key (all six); `tests/runner-i18n.test.mjs` holds each
   to every English key, with the same placeholders (all of them, not only none extra), its
   own words, English's line breaks and leading spaces (a fragment that follows other words),
   and the manifest's description within Chrome's 132 characters. A language added partial is
   left out of `COMPLETE` until it has every key.
3. **Drafts are listed, as Il Conto lists its own.** `_locales/<lang>/_unreviewed.json` lists
   the keys whose words nobody has reviewed yet: the 366 new French ones, and every key of the
   four new languages. Sorted, each once (`--format` writes them so), each a key the language
   has, none for English. The build copies only each language's `messages.json`, so the lists
   never ship. A reviewer reads the words in place, corrects them and takes the keys off.
4. **The catalogue's notes in the same six** (`catalogue/adapters.json`, each adapter's
   description and every version's change): JSON has no comments, so the Italian, German,
   Spanish and Portuguese are first drafts as of this date, as Il Conto's data packs' texts are
   (ADR-1292's amendment), and its test holds every text to all six.
5. **Not translated: what an adapter says itself.** Its log lines (`ctx.log`) and the
   messages it ends a run with are the adapter's own English, passed as values (decision 4):
   the adapters are code from other repositories as much as this one, and their lines are for
   reports to their authors. The shared source pages' lines stay in the languages Il Conto's
   pinned `@ilconto/source-pages` speaks (English and French at this pin): in the four new
   languages they show in English beside the extension's words until the pin moves to an
   Il Conto whose source pages speak them.
