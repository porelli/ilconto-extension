// Il Conto extension: "Export all", "Export to Il Conto" and "Save files"
// (ADR-1005).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The bank-adapters design's goals 4 and 5, over the runner (runner/runs.js):
// - the person's sources: adapters (bundled or local, or a recipe from the
//   catalogue) they chose for "Export all", each with the page a run starts
//   on and, per destination, the day it last reached it (Il Conto, files);
// - "Export all" runs every source, one after the other, each in a tab the
//   runner opens and closes: a copy of a tab of the person's open on the
//   source's site, as the popup's run copies its tab (a sign-in kept in the
//   tab's sessionStorage comes with it, ADR-1002's amendment of
//   2026-11-27), else a new one at its page; from a week before its last export (Il Conto
//   drops what it already has): the earliest of the chosen destinations'
//   days, so neither misses rows only the other received; for Il Conto,
//   earlier when Il Conto has less of it than that (a run undone there):
//   a week before the newest day Il Conto has of its accounts (a bank's,
//   `GET /api/v1/import/institutions`, asked before every export to Il
//   Conto but its first) or of its receipts (a store's, `GET
//   /api/v1/import/known`), from the start when it has none, never before
//   the person's first day, as before when Il Conto doesn't answer
//   (ADR-1005, amended 2026-12-21). The first day kept is only one the
//   person chose (a bank's first export with none starts the day after
//   the last Il Conto has, asked as it runs), and "Export everything
//   again" reads everything, that day aside, until it reached Il Conto;
//   a source whose site signed the person out
//   says so, with "Sign in" (the adapter's sign-in page, else its source's
//   page, in a tab of the person's own) and
//   "Export again": nobody is asked to sign in anywhere else. Each source
//   ends complete, partial (with each account's reason), signed out, site
//   changed, failed, or skipped (paused by the person);
// - "Export to Il Conto" sends what each run read to the person's Il Conto
//   (runner/ilconto.js) as soon as its run ended (the run's guard is gone by
//   then), with the adapter's provenance and the run's network report
//   (ADR-1037); "Save files" keeps the run's files (the shared source
//   pages' formats, vendor/ilconto/source-pages.js, ADR-1041) for the
//   panel to save, one part of a file per message (a message holds
//   64 MiB at most in Chrome). Both may be chosen; a run for Il Conto
//   alone of a source that reached it before is told what Il Conto already
//   has of the adapter's stores (its `known`, ADR-1329), so it skips the
//   pages it would only read again;
// - a run for Il Conto ends only once Il Conto took what it read (until then
//   it runs, never "complete"); what it read is kept in `storage.local`
//   meanwhile (`ilconto.unsent`), so a send that failed, or a background that
//   stopped, loses nothing: "Send again" sends it without running the site
//   again (ADR-1005, amended 2026-12-19);
// - a store's first export to Il Conto in this browser (no first day chosen)
//   starts a week before the newest Il Conto has of it (`GET
//   /api/v1/import/known`: its newest purchase day, from an Il Conto listing
//   `import.known.dates`, else when it last got the store's receipts), as a
//   bank's starts after its accounts' last day; everything only when Il
//   Conto has none, or after "Export everything again". An adapter reading
//   only claims has no accounts: each of its runs reads from the person's
//   first day, else everything (Il Conto keeps each claim once, updating
//   one that changed), whatever accounts its institution's domain has
//   there (another adapter's, 2026-12-22);
// - each source's last run (when, how it ended, why), for its row;
// - while a source runs, what it does now (its adapter's progress: its
//   message, or steps done of how many, and what it waits for the person
//   to do in its tab), how many rows it read so far and when there was last
//   news of it, and when its run began, for the pages' pinned line; each run's
//   start and end go with its review batches to an Il Conto that takes them
//   (`import.run_times`), so its source run there lasts as long as it did;
// - Il Conto's ADR-1391, each part only to an Il Conto listing it: a review
//   batch names the run's accounts by their names on the site
//   (`import.account_names`), a receipts upload carries the run's times; a
//   run that sent nothing (it failed, found nothing, or was signed out and
//   then skipped) is reported alone once the source is over, and a partial
//   one after its batches, as their export (`import.source_runs`): its
//   outcome, its reason and accounts' problems as codes, never words; the
//   answers' `review_path` is the line's "Review in Il Conto";
// - a source whose site signed the person out waits for them (ADR-1351)
//   instead of ending: its sign-in page in a tab of theirs, brought to the
//   front with a banner saying so, "Skip this one" and "Stop"; each load of
//   that tab on the adapter's hosts runs it again from there (its own
//   signed-in check), and once it reads, Export all carries on by itself.
//   The others run meanwhile; those likely to ask (signed out last time, or
//   no tab of the person's on their site) go first, so the person signs in
//   at the start and can then leave it.
// One export at a time, and no run by hand while it goes on (from the moment
// it is asked for: two clicks start one).
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoExport = api;
})(globalThis, (I18n) => {
  'use strict';

  const SOURCES = 'ilconto.sources';
  /**
   * What runs for Il Conto read and Il Conto hasn't taken yet, by source key
   * (each run's outputs, network report and times, the adapter's provenance):
   * kept in `storage.local` from the moment a run read until Il Conto took
   * it, so a send that failed, or a background that stopped meanwhile, loses
   * nothing ("Send again" sends it without running the site again).
   */
  const UNSENT = 'ilconto.unsent';
  /** Where the background says an export started or ended, in the session's storage: every open page follows it from there (runner/live-line.js's EXPORT_KEY). */
  const CHANGED = 'ilconto.export';
  /** The most of a run's outputs kept to send again, as JSON characters (`storage.local` holds 10 MiB in Chrome). */
  const UNSENT_CHARS = 8 * 1024 * 1024;
  /** How far before its last export a source's next export starts. */
  const OVERLAP_DAYS = 7;
  const DAY_MS = 86_400_000;
  /** Outcomes after which what the run read goes out. */
  const READ = new Set(['complete', 'partial']);

  /**
   * Whether a run that ended `status`, its adapter having kept `kept`
   * (ADR-1002 decision 41), counts as an export of its source once Il Conto
   * took it (ADR-1005 decision 16): a complete one, and a partial one only
   * because a part of it stopped, which its adapter says by keeping
   * `resumes` (what it reads again next run, in its own form). Any other
   * partial one doesn't: its next run reads as this one did.
   */
  const delivers = (status, kept) => status === 'complete' || (status === 'partial' && kept !== null && typeof kept === 'object' && kept.resumes !== undefined && kept.resumes !== null);
  /** What a stopped connection to Il Conto says for every source after it. */
  const STOPS = new Set(['signed_out', 'not_connected', 'permission_missing']);
  /** The destinations, each with its own last export. */
  const DESTINATIONS = ['ilconto', 'files'];
  /**
   * The most of a file one message carries, in characters: 8 Mi of base64
   * (a multiple of 4, so each part decodes alone) or of text, at most 48 MiB
   * as JSON even all escaped, under Chrome's 64 MiB a message.
   */
  const PART_CHARS = 8 * 1024 * 1024;

  class ExportError extends Error {
    constructor(code, message) {
      super(I18n.word(I18n.BASE, message));
      if (I18n.isCoded(message)) Object.assign(this, { word: message.word, params: message.params });
      this.name = 'ExportError';
      this.code = code;
    }
  }

  /**
   * The day `since` a source's run starts from: a week before its last
   * export; the first time, the day the person chose (else the adapter's own
   * default).
   */
  function sinceOf(lastExport, from) {
    if (!lastExport) return from || undefined;
    return new Date(Date.parse(lastExport) - OVERLAP_DAYS * DAY_MS).toISOString().slice(0, 10);
  }

  /** The day after `day` (YYYY-MM-DD). */
  const dayAfter = (day) => new Date(Date.parse(day) + DAY_MS).toISOString().slice(0, 10);

  /**
   * Where a new source of `manifest`'s first export starts, by what Il
   * Conto has (`at`, accountsAt's): the day after the earliest last day of
   * its institutions found there; null (everything) when none is, or one
   * has no day, or the adapter reads no accounts (a store's, a benefits
   * plan's: its institution's accounts there are another adapter's).
   */
  function firstDay(manifest, at) {
    if (!readsAccounts(manifest)) return null;
    const last = lastDayOf(manifest, at);
    return last === null ? null : dayAfter(last);
  }

  /**
   * The last day Il Conto has of `manifest`'s accounts, by what it says of
   * their institutions (`at`, by domain: `GET /api/v1/import/institutions`'s
   * `last_day`, the earliest among each one's accounts): the earliest of
   * those found; null (it has nothing to skip) when none is, or one has no
   * day (an account not mapped yet, or empty).
   */
  function lastDayOf(manifest, at) {
    const days = manifest.institutions.filter((i) => at.has(i.domain)).map((i) => at.get(i.domain));
    if (days.length === 0 || days.includes(null)) return null;
    return days.sort()[0];
  }

  /**
   * Where a run for Il Conto starts (ADR-1005, amended 2026-12-21): from
   * `since` (sinceFor's, its last exports less a week; undefined, from the
   * start), unless Il Conto has less of it than that says (`back`: a week
   * before the newest day Il Conto has of its accounts or receipts, null
   * when it has none of them, undefined when it didn't say): then from
   * `back`, or from the start. Never before the person's first day `from`.
   */
  function startFor(since, back, from) {
    if (since === undefined || back === undefined) return since;
    const floor = from || undefined;
    const day = back === null || (floor !== undefined && back < floor) ? floor : back;
    return day === undefined || day < since ? day : since;
  }

  /**
   * Whether Il Conto lacks something a source's exports sent it (ADR-1005
   * decision 15), so that its next run goes back past `since` (startFor's
   * `back`): `delivered` is the newest day of a row its exports to Il Conto
   * sent and Il Conto took (null: none ever; undefined: not known, its last
   * export from before the extension kept it), `newest` the newest day Il
   * Conto has of it now (lastDayOf's, or a store's newest purchase; null:
   * nothing; undefined: it can't say). Never when it sent nothing; when
   * either isn't known, as before (it may); else when Il Conto has nothing
   * of it, or its newest day is before what was delivered (a run undone or
   * still waiting for review there, rows deleted).
   */
  function lacks(delivered, newest) {
    if (delivered === null) return false;
    if (delivered === undefined || newest === undefined) return true;
    return newest === null || newest < delivered;
  }

  /**
   * Whether Il Conto lacks something a source's exports sent it, account by
   * account (ADR-1005 decision 15, amended 2026-12-24): `deliveredBy` is the
   * newest day each account (by the id the adapter sends) was delivered and
   * taken, `accounts` the last day Il Conto has of each (`GET
   * /api/v1/import/institutions`' `accounts`, by the same ids; null: not
   * mapped yet, or empty). Some account behind what was delivered to it, or
   * one delivered rows that Il Conto has nothing of, is `{behind: true,
   * newest}`, `newest` the earliest of their days (null when one has none);
   * else `{behind: false}`, however their days differ from one another (a
   * dormant account's beside an active one's, which the institution's
   * earliest day took for a gap every run). Undefined when it can't tell: an
   * Il Conto that lists no accounts, a source that kept no day per account.
   */
  function lacksBy(deliveredBy, accounts) {
    if (deliveredBy === undefined || accounts === undefined) return undefined;
    const days = [];
    for (const [id, delivered] of Object.entries(deliveredBy)) {
      if (!isDay(delivered)) continue;
      const has = accounts.has(id) ? accounts.get(id) : null;
      if (has === null) return { behind: true, newest: null };
      if (has < delivered) days.push(has);
    }
    return days.length === 0 ? { behind: false } : { behind: true, newest: days.sort()[0] };
  }

  /**
   * The latest of the days Il Conto has of a source's accounts (`accounts`,
   * accountsIn's), null when it has none of them: what a source that kept no
   * day per account (its last export from before 1.0.16) set its newest
   * delivered row against, like with like. The institution's day is the
   * earliest of them, so Bitstamp's newest row (a USD card purchase, a day
   * after its EUR account's newest) still took it for a gap (2026-12-24).
   */
  function latestOf(accounts) {
    const days = [...accounts.values()].filter(isDay).sort();
    return days.length === 0 ? null : days.at(-1);
  }

  /**
   * What each account Il Conto lists at `manifest`'s institutions has (`got`,
   * `GET /api/v1/import/institutions`' answer): its last day by account id,
   * the earliest when two institutions list one, none when either has none;
   * undefined when an institution's entry lists no `accounts` (an Il Conto
   * from before them).
   */
  function accountsIn(manifest, got) {
    const domains = new Set(manifest.institutions.map((i) => i.domain));
    const out = new Map();
    for (const entry of got.filter((i) => i && domains.has(i.domain))) {
      if (!Array.isArray(entry.accounts)) return undefined;
      for (const a of entry.accounts.filter((x) => x && typeof x.account_id === 'string')) {
        const day = isDay(a.last_day) ? a.last_day : null;
        const before = out.has(a.account_id) ? out.get(a.account_id) : undefined;
        out.set(a.account_id, before === undefined ? day : before === null || day === null ? null : (day < before ? day : before));
      }
    }
    return out;
  }

  /** Statuses of a record Il Conto didn't take: held for its account's mapping (kept on it), or refused. */
  const NOT_TAKEN = new Set(['held', 'invalid', 'forbidden']);

  /**
   * The newest day of `records` (a review batch's) Il Conto took, by its
   * `results` (one per record, by `index`): every one but those it held or
   * refused; null when none.
   */
  function newestTaken(records, results) {
    const left = new Set((Array.isArray(results) ? results : []).filter((r) => r && NOT_TAKEN.has(r.status)).map((r) => r.index));
    return newestDay(records.filter((_, i) => !left.has(i)));
  }

  /**
   * The newest day Il Conto took of each account among `records` (by its
   * `account_id`), by `results` as newestTaken reads them: `{id: day}`.
   */
  function newestTakenBy(records, results) {
    const left = new Set((Array.isArray(results) ? results : []).filter((r) => r && NOT_TAKEN.has(r.status)).map((r) => r.index));
    const out = {};
    records.forEach((r, i) => {
      const day = String((r && r.date) || '').slice(0, 10);
      if (left.has(i) || !isDay(day) || typeof r.account_id !== 'string') return;
      out[r.account_id] = later(out[r.account_id] || null, day);
    });
    return out;
  }

  /** The newest of `rows`' days (each `date`'s YYYY-MM-DD), or null. */
  const newestDay = (rows) => rows.map((r) => String((r && r.date) || '').slice(0, 10)).filter(isDay).sort().pop() || null;

  /** The later of days `a` and `b`, either of which may be null. */
  const later = (a, b) => (a === null || (b !== null && b > a) ? b : a);

  /**
   * Whether a source's run for `destinations` is told what Il Conto already
   * has (ADR-1329): only one whose data goes to Il Conto alone (a file holds
   * what the run read, whole), and once the source reached Il Conto before
   * (its first export, and one after "Export everything again", send its
   * whole history).
   */
  const knows = (source, destinations) => Boolean(destinations.ilconto && !destinations.files && source.last && source.last.ilconto);

  /**
   * The day `since` a source's run for `destinations` starts from: before the
   * earliest of their last exports, so each gets every row since it last got
   * some; from the start for a destination that got nothing yet (the
   * person's first day, if they chose one); everything after "Export
   * everything again", until it reached Il Conto. A run for
   * Il Conto may then start earlier still, by what Il Conto has (startFor).
   */
  function sinceFor(source, destinations) {
    // "Export everything again" (ADR-1052): everything the site gives, the person's first day aside, until it reached Il Conto.
    if (source.everything === true) return undefined;
    const last = source.last || {};
    const days = DESTINATIONS.filter((d) => destinations[d]).map((d) => last[d] || null);
    if (days.includes(null)) return sinceOf(null, source.from);
    return sinceOf(days.sort()[0], source.from);
  }

  /** Whether `manifest`'s adapter is a store's: it reads receipts only (no accounts, whose last days say where a first export starts). */
  const isStore = (manifest) => Array.isArray(manifest.outputs) && manifest.outputs.length > 0 && manifest.outputs.every((o) => o === 'receipts');

  /**
   * The outputs that are no account's rows: an adapter whose outputs are
   * only these reads no accounts (a store's receipts, a benefits plan's
   * claims), so the last day Il Conto has of its institution's accounts
   * says nothing of it. A claims adapter on a bank's domain (Canada Life
   * benefits beside Canada Life's retirement accounts, 2026-12-22) would
   * otherwise start after those accounts' last day and send nothing.
   */
  const NOT_ACCOUNTS = new Set(['receipts', 'claims']);
  /**
   * Whether `manifest`'s adapter reads benefit claims only (Il Conto's
   * ADR-1393): every run of it reads from the person's first day, else its
   * whole history. Il Conto keeps each claim once (by its id) and updates
   * one that changed, while the import API lists none it has: a claim
   * decided, or read better by a new version of its adapter, long after it
   * was first sent still reaches it.
   */
  const isClaims = (manifest) => Array.isArray(manifest.outputs) && manifest.outputs.length > 0 && manifest.outputs.every((o) => o === 'claims');
  /** Whether `manifest`'s adapter reads accounts (a bank's, a broker's), not only receipts or claims. */
  const readsAccounts = (manifest) => Array.isArray(manifest.outputs) && manifest.outputs.some((o) => !NOT_ACCOUNTS.has(o));

  /** The manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
  const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

  /** The page a source starts on by default: its first host, at its root. */
  const startPage = (manifest) => `https://${hostNames(manifest)[0].replace(/^\*\./, '')}/`;

  /**
   * The runner's codes that mean the extension couldn't run the source here
   * (its setup: a permission, user scripts, a tab, a pause), each said in the
   * shared words as "it couldn't run here", what to do in the extension's.
   */
  const SETUP = new Set(['user_scripts_off', 'permission_missing', 'tab_not_on_hosts', 'url_invalid', 'privacy_locked', 'approval_missing', 'network', 'not_running']);
  /** The runner's refusals of a run from a tab that wasn't on an https page of the adapter's hosts: nothing ran there. */
  const OFF_THE_PAGE = new Set(['url_invalid', 'tab_not_on_hosts']);
  /** What a server lists in its capabilities when it takes an optional field the extension sends (Il Conto's `GET /api/v1/version`). */
  const CAPABILITIES = {
    countries: 'import.provenance.countries',
    blockedWrites: 'network.blocked_writes',
    ownFiles: 'network.own_files',
    // A page the adapter opened (`ctx.page.navigate`, Il Conto's ADR-1228).
    navigation: 'network.navigation',
    // The receipts format 1.1's optional fields (Il Conto's ADR-1200).
    taxIncluded: 'receipts.tax_included',
    tenderCharged: 'receipts.tender_charged',
    tenderPaidOn: 'receipts.tender_paid_on',
    // The receipts format 1.2's optional field: a line's return day (Il Conto's ADR-1261).
    lineReturnBy: 'receipts.line_return_by',
    // The receipts format 1.3's optional fields: a line's seller and its department's path.
    lineSeller: 'receipts.line_seller',
    lineDepartmentPath: 'receipts.line_department_path',
    // A receipt's `document`, the store's own (its invoice PDF, or its saved order page), kept beside its lines (Il Conto's ADR-1431).
    storeDocument: 'receipts.store_document',
    // A receipt sent before as its store's document alone (`document_only`, format 1.4, Il Conto's ADR-1454):
    // the document of an order outside a run's days, the receipt as Il Conto has it.
    documentOnly: 'receipts.document_only',
    // A review batch's `started_at` and `ended_at`: when the run that read it began and ended, so
    // its source run in Il Conto's history lasts as long as the run did (not 0 s from the batch's arrival).
    runTimes: 'import.run_times',
    // `GET /api/v1/import/known`'s receipts with their purchase day (`date`, YYYY-MM-DD): where a store's
    // first export starts (a week before the newest); without it, a week before the newest `imported_at`.
    knownDates: 'import.known.dates',
    // `POST /api/v1/import/source-runs` (Il Conto's ADR-1391): a run that sent nothing, or ended
    // partial after its review batches, reported as it ended, so Il Conto's history and Sources keep it.
    sourceRuns: 'import.source_runs',
    // A review batch's `accounts`: each account's name on the site, shown in Il Conto instead of its id.
    accountNames: 'import.account_names',
    // Each such account's `kind` (chequing, savings, credit_card...), shown when choosing its account (Il Conto's ADR-1404).
    accountKinds: 'import.account_kinds',
    // `POST /api/v1/import/claims`: an adapter's benefit claims (Il Conto's ADR-1393).
    claims: 'import.claims',
  };

  /**
   * What a run whose data goes to Il Conto is told its Il Conto takes
   * (`ctx.extension.takes`, ADR-1002 decision 41): the capabilities an
   * adapter reads more for, so it reads nothing a server would drop:
   * `receipts.store_document`, a store's adapter fetching its receipts'
   * documents only for an Il Conto that keeps them, and
   * `receipts.document_only`, the documents of older receipts sent alone.
   */
  const RUN_TAKES = new Set([CAPABILITIES.storeDocument, CAPABILITIES.documentOnly]);

  /** The most accounts a review batch names, or a run's report says it couldn't read (Il Conto's ADR-1391). */
  const MAX_ACCOUNTS = 1000;
  /**
   * `value` as a code Il Conto keeps for a run's reason or an account's
   * problem (lower-case letters, digits and `_`, up to 64), else null:
   * never words, which may hold what the site showed.
   */
  const codeOf = (value) => (typeof value === 'string' && /^[a-z0-9_]{1,64}$/.test(value.trim()) ? value.trim() : null);
  /** What an account a run couldn't read is said to have when its site script gave words, not a code: "couldn't be read". */
  const UNREADABLE = 'unreadable';

  /**
   * The accounts a run read, as a review batch names them under
   * `import.account_names`: `{account_id, institution_name, name}` of its
   * `accounts` output, with its `kind` when `kinds` (`import.account_kinds`,
   * a code Il Conto keeps: `[a-z_]` up to 32), its other fields left out;
   * at most MAX_ACCOUNTS.
   */
  function siteAccounts(outputs, kinds = false) {
    const named = (v) => typeof v === 'string' && v.trim() !== '';
    const kindOf = (v) => (typeof v === 'string' && /^[a-z_]{1,32}$/.test(v) ? { kind: v } : {});
    return ((outputs && outputs.accounts) || [])
      .filter((a) => a && named(a.account_id) && named(a.institution_name))
      .slice(0, MAX_ACCOUNTS)
      .map((a) => ({ account_id: a.account_id, institution_name: a.institution_name, name: named(a.name) ? a.name.trim() : null, ...(kinds ? kindOf(a.kind) : {}) }));
  }

  /**
   * The accounts a partial run couldn't read, as its report says them:
   * each by its id and the name the run read for it (`label`), its
   * problem a code (its site script's, else UNREADABLE: its words are
   * never sent); at most MAX_ACCOUNTS.
   */
  function failedAccounts(report) {
    const named = new Map(siteAccounts(report.outputs).filter((a) => a.name !== null).map((a) => [a.account_id, a.name]));
    return ((report.result && report.result.accounts) || [])
      .filter((a) => a && typeof a.account_id === 'string' && a.account_id !== '')
      .slice(0, MAX_ACCOUNTS)
      .map((a) => ({ account_id: a.account_id, ...(named.has(a.account_id) ? { label: named.get(a.account_id) } : {}), problem: codeOf(a.reason) || UNREADABLE }));
  }

  /**
   * How a run ended, as its report to Il Conto says it (ADR-1391): its
   * outcome (a stopped or aborted one `interrupted`), its reason's code
   * (the runner's or its site script's, `code`; words are never sent),
   * the accounts a partial run couldn't read, what started it (`one`: a
   * source run alone, else Export all) and the day it read from.
   */
  function ranAs(report, status, code, one, since) {
    const reason = codeOf(code);
    return {
      outcome: status === 'failed' && reason !== null && SHARED_AS[reason] === 'interrupted' ? 'interrupted' : status,
      reason,
      accounts_failed: status === 'partial' && report ? failedAccounts(report) : [],
      trigger: one ? 'manual' : 'update_all',
      since: isDay(since) ? since : null,
    };
  }

  /** A run's report (`ran`, ranAs's) of `provenance`, from `times`, with `more` (its export, its network report). */
  const runReport = (provenance, ran, times, more) => ({
    provenance,
    outcome: ran.outcome,
    ...(ran.reason === null ? {} : { reason: ran.reason }),
    trigger: ran.trigger,
    started_at: times.started_at,
    ended_at: times.ended_at,
    ...(ran.since === null ? {} : { since: ran.since }),
    ...(ran.accounts_failed.length === 0 ? {} : { accounts_failed: ran.accounts_failed }),
    ...more,
  });

  /** How far a review path says more than another: a review first, then Account mapping, then the history. */
  const pathRank = (p) => (p.startsWith('/import?') ? 0 : p.startsWith('/imports/accounts') ? 1 : 2);

  /**
   * Where the person sees in Il Conto (at `base`, the connection's
   * address) what a run sent: its answer's `review_path`, from the web's
   * root, on that Il Conto only; else null.
   */
  function reviewUrl(base, reviewPath) {
    if (typeof base !== 'string' || typeof reviewPath !== 'string' || !reviewPath.startsWith('/') || reviewPath.startsWith('//')) return null;
    try {
      const url = new URL(`${base.replace(/\/+$/, '')}${reviewPath}`);
      return url.origin === new URL(base).origin ? url.href : null;
    } catch {
      return null;
    }
  }

  /** A day, YYYY-MM-DD, that is one. */
  const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

  /**
   * Where a store's first export starts by what Il Conto has of it
   * (`got`, its `GET /api/v1/import/known` answer for receipts; `dated`,
   * whether it lists `import.known.dates`): a week before its newest
   * purchase (`basis` 'order'), else, from an Il Conto that gives no
   * purchase days, a week before it last got the store's receipts
   * ('imported'); everything (`day` null, 'nothing') when it has none;
   * null when the answer says nothing usable.
   */
  function storeStartOf(got, dated) {
    return startOfNewest(storeNewest(got, dated));
  }

  /** Where a store's export starts by `known` (storeNewest's), or null. */
  function startOfNewest(known) {
    return known === null ? null : { day: known.newest === null ? null : sinceOf(known.newest), basis: known.basis };
  }

  /**
   * The newest day Il Conto has of a store, by `GET /api/v1/import/known`'s
   * answer `got` (`dated` as storeStartOf's): `{newest, basis}`, `newest`
   * null when it has no receipt of it; null when it said nothing usable.
   */
  function storeNewest(got, dated) {
    if (!got || !Array.isArray(got.receipts)) return null;
    if (got.receipts.length === 0) return { newest: null, basis: 'nothing' };
    const days = dated ? got.receipts.map((r) => r && r.date).filter(isDay) : [];
    const basis = days.length > 0 ? 'order' : 'imported';
    const newest = (days.length > 0 ? days : got.receipts.map((r) => String((r && r.imported_at) || '').slice(0, 10)).filter(isDay)).sort().pop();
    return newest === undefined ? null : { newest, basis };
  }

  /** The outputs a run's count of rows adds up (its accounts are not rows), as the sources page counts them. */
  const ROWS = ['transactions', 'investments', 'balances', 'grants', 'receipts', 'claims'];
  /** The most of an adapter's progress message a source's line shows. */
  const MESSAGE_CHARS = 200;
  /** What an adapter's progress may say it waits for the person to do in the run's tab (`needs_you`). */
  const NEEDS = new Set(['sign_in', 'check', 'step_up']);

  /**
   * The adapter's own words when run `report` ended signed out on a
   * step-up: the person is signed in, and the site asks them to confirm
   * it's them in the tab (Bitstamp's security code). The adapter says so
   * by its last progress (`needs_you: 'step_up'`, the runtime's outcomes
   * having none for it) before its status; null for any other end.
   */
  function stepUpOf(report) {
    if (!report || !report.result || report.result.outcome !== 'signed_out' || !Array.isArray(report.progress)) return null;
    const last = report.progress[report.progress.length - 1];
    if (!last || last.needs_you !== 'step_up') return null;
    const said = typeof report.result.reason === 'string' ? report.result.reason.trim() : '';
    return said === '' ? null : said.slice(0, 2 * MESSAGE_CHARS);
  }

  /** What an adapter's last progress says when its partial run needs a page of its site loaded in the person's tab (pageOf). */
  const PAGE = 'page';
  /** The most of that page's name its button shows ("Open Transaction History"). */
  const PAGE_TITLE_CHARS = 60;
  /** The ends a page to load is heard on: a partial run, and one a site check stopped before it read (signed out). */
  const PAGE_ENDS = new Set(['partial', 'signed_out']);

  /**
   * The page an adapter's run `report` asks to have loaded in the person's
   * tab before it can read the rest (a partial run), or anything (a site
   * check that stopped it before it read: signed out, as the runtime's
   * outcomes have none for it), as its last progress says it (`needs_you:
   * 'page'`, its `message` what to do, and `page`: `{url, title}`):
   * Bitstamp's card history answers its security page, and its site check
   * a script page, until its Transaction History has loaded in the tab with
   * its own scripts (the operator's findings of 2026-12-25). `{url, title,
   * reason}`, only for an https page on the adapter's own hosts
   * (`allowed(hostname)`, its manifest's), with no credentials in it, a
   * name of at most PAGE_TITLE_CHARS and words of what to do; null for any
   * other end.
   */
  function pageOf(report, allowed) {
    if (!report || !report.result || !PAGE_ENDS.has(report.result.outcome) || !Array.isArray(report.progress)) return null;
    const last = report.progress[report.progress.length - 1];
    if (!last || last.needs_you !== PAGE || !last.page || typeof last.page !== 'object') return null;
    const title = typeof last.page.title === 'string' ? last.page.title.trim() : '';
    const reason = typeof last.message === 'string' ? last.message.trim() : '';
    if (title === '' || title.length > PAGE_TITLE_CHARS || reason === '' || typeof last.page.url !== 'string') return null;
    let url;
    try {
      url = new URL(last.page.url);
    } catch {
      return null;
    }
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || !allowed(url.hostname)) return null;
    return { url: url.href, title, reason: reason.slice(0, 2 * MESSAGE_CHARS) };
  }

  /**
   * What a running source does now, from its adapter's latest progress
   * (`ctx.progress`, any object): its message (`Account 3 of 7`), else
   * how many of its steps are done of how many (`done`, `total`), and
   * what it waits for the person to do in the run's tab (`needs_you`:
   * `sign_in`, `check` for a puzzle or a check the site shows, `step_up`
   * for a code the site asks for though signed in (stepUpOf), or
   * `you` for anything else it names). Null for nothing it can say. A
   * page to load (pageOf) waits for no one while the run goes on: the
   * export asks for it once the run ended.
   */
  function stepOf(progress) {
    if (progress === null || typeof progress !== 'object') return null;
    const message = typeof progress.message === 'string' && progress.message.trim() !== '' ? progress.message.trim().slice(0, MESSAGE_CHARS) : null;
    const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
    const [done, total] = [count(progress.done), count(progress.total)];
    const steps = done !== null && total !== null && total > 0;
    const needs = NEEDS.has(progress.needs_you) ? progress.needs_you : progress.needs_you && progress.needs_you !== PAGE ? 'you' : null;
    if (message === null && !steps && needs === null) return null;
    return { message, done: steps ? Math.min(done, total) : null, total: steps ? total : null, needs_you: needs };
  }

  /** How many rows `outputs` (a run's, by kind) holds. */
  const rowsIn = (outputs) => ROWS.reduce((n, k) => n + (outputs && Array.isArray(outputs[k]) ? outputs[k].length : 0), 0);

  /**
   * `receipts` as a server that takes `takes` (its capabilities) reads them:
   * the receipts format 1.1's fields (Il Conto's ADR-1200) only when it lists
   * each, as an older one holds a receipt with a field it doesn't know back.
   * Without `receipts.tax_included`, a tax already in the line prices is left
   * out, as before 1.1 (added to the subtotal, it would count twice); without
   * `receipts.tender_charged` or `receipts.tender_paid_on`, a tender has no
   * `charged` or `paid_on`; without `receipts.line_return_by` (format 1.2,
   * ADR-1261), a line has no `return_by`; without `receipts.line_seller` or
   * `receipts.line_department_path` (format 1.3), no `seller` or
   * `department_path`; without `receipts.store_document` (Il Conto's
   * ADR-1431), a receipt has no `document` (an older one holds such a
   * receipt back); without both it and `receipts.document_only` (ADR-1454),
   * a receipt's document alone isn't sent at all. The adapters write them
   * all; a receipts file keeps them (it is read by an Il Conto that takes them).
   */
  function receiptsFor(receipts, takes) {
    const included = takes.includes(CAPABILITIES.taxIncluded);
    const charged = takes.includes(CAPABILITIES.tenderCharged);
    const paidOn = takes.includes(CAPABILITIES.tenderPaidOn);
    const returnBy = takes.includes(CAPABILITIES.lineReturnBy);
    const seller = takes.includes(CAPABILITIES.lineSeller);
    const departmentPath = takes.includes(CAPABILITIES.lineDepartmentPath);
    const document = takes.includes(CAPABILITIES.storeDocument);
    const alone = document && takes.includes(CAPABILITIES.documentOnly);
    if (included && charged && paidOn && returnBy && seller && departmentPath && alone) return receipts;
    const sent = alone ? receipts : receipts.filter((r) => !(r && typeof r === 'object' && 'document_only' in r));
    const line = (l) => {
      const { return_by: r, seller: s, department_path: d, ...rest } = l;
      return { ...rest, ...(returnBy && r !== undefined ? { return_by: r } : {}), ...(seller && s !== undefined ? { seller: s } : {}), ...(departmentPath && d !== undefined ? { department_path: d } : {}) };
    };
    const tender = (t) => {
      const { charged: c, paid_on: p, ...rest } = t;
      return { ...rest, ...(charged && c !== undefined ? { charged: c } : {}), ...(paidOn && p !== undefined ? { paid_on: p } : {}) };
    };
    return sent.map(({ document: d, ...r }) => ({
      ...r,
      ...(document && d !== undefined ? { document: d } : {}),
      ...(Array.isArray(r.taxes) && !included ? { taxes: r.taxes.filter((t) => !t.included).map(({ included: _drop, ...t }) => t) } : {}),
      ...(Array.isArray(r.tenders) ? { tenders: r.tenders.map(tender) } : {}),
      ...(Array.isArray(r.lines) ? { lines: r.lines.map(line) } : {}),
    }));
  }
  /** The runner's codes the shared pages have words for under another code (Il Conto's REASONS). */
  const SHARED_AS = { paused: 'interrupted', aborted: 'interrupted', adapter_unknown: 'gone' };
  /**
   * The runner's codes that mean the adapter asked for what its manifest
   * doesn't declare, or broke its contract: it needs an update (as Il
   * Conto's web says of the same codes, its BY_ADAPTER_UPDATE).
   */
  const BY_ADAPTER_UPDATE = new Set([
    'request_blocked', 'host_not_declared', 'header_not_declared', 'storage_key_not_declared', 'cookie_not_declared', 'output_not_declared', 'output_invalid',
    'capability_missing', 'method_not_allowed', 'op_unknown', 'pdf_layout_unknown', 'file_unknown', 'files_too_large', 'recipe_invalid', 'status_invalid',
  ]);
  /**
   * The codes that mean the site script broke the extension's rules and the
   * extension stopped its run, sending nothing (the runtime's refusals and
   * the runner's): each said in plain words, by what the site script tried,
   * as its bug and not the person's, with "Report it" (the operator's
   * report of 2026-12-19: "Its site script said: secret_in_output." read as
   * a raw code, the blocked hosts after it as if they were the cause).
   */
  const STOPPED = {
    secret_in_output: 'run_stopped_secret',
    host_not_declared: 'run_stopped_host',
    request_blocked: 'run_stopped_host',
    write_not_declared: 'run_stopped_write',
    write_blocked: 'run_stopped_write',
    method_not_allowed: 'run_stopped_write',
    capability_missing: 'run_stopped_read',
    header_not_declared: 'run_stopped_read',
    storage_key_not_declared: 'run_stopped_read',
    cookie_not_declared: 'run_stopped_read',
    known_not_declared: 'run_stopped_read',
    output_not_declared: 'run_stopped_output',
    output_invalid: 'run_stopped_output',
    status_invalid: 'run_stopped_output',
    request_invalid: 'run_stopped_broken',
    op_unknown: 'run_stopped_broken',
    pdf_layout_unknown: 'run_stopped_broken',
    file_unknown: 'run_stopped_broken',
    recipe_invalid: 'run_stopped_broken',
  };
  /** The field a secret_in_output refusal names ("transactions[3].description"), else null: its path, never a value. */
  const fieldOf = (message) => {
    const found = / holds a token the adapter read$/.exec(String(message || ''));
    return found === null ? null : String(message).slice(0, found.index);
  };

  /**
   * A run the extension stopped (one of STOPPED), for its line: what the
   * site script tried, in plain words, then where (a token's field) or what
   * the check said; `stopped` its code and `field` the field, for "Report
   * it". The shared code where the shared pages have one.
   */
  function stoppedOf(code, refusal, name, reasons) {
    const field = refusal ? fieldOf(refusal.message) : null;
    let said = null;
    if (field !== null) said = I18n.coded('run_stopped_where', { field });
    else if (refusal && refusal.word) said = refusalWords(refusal);
    else if (refusal && refusal.message) said = I18n.coded('run_stopped_said', { said: refusal.message });
    return {
      status: 'failed',
      reason: reasons.includes(code) ? code : null,
      detail: [I18n.coded(STOPPED[code], { name }), said].filter(Boolean),
      stopped: code,
      field,
    };
  }

  /**
   * The run's notice for its line (its words, coded, else its text); after
   * a stop, only the hosts the page had blocked, as usual: they didn't stop it.
   */
  function noticeLine(report, stopped) {
    if (!report.notice) return null;
    if (!stopped) return report.notice.words || report.notice.text;
    const hosts = [...new Set(report.notice.blocked.map((b) => b.host))];
    return I18n.coded('run_blocked_as_usual', { hosts: hosts.join(', ') });
  }

  /** What the extension says, in its own words, of the runner's codes the shared line can't say. */
  const SETUP_TEXT = {
    network: I18n.coded('run_setup_network'),
    not_running: I18n.coded('run_setup_not_running'),
  };
  /** An error's words: its coded message (runner/i18n.js) when it has one, else its text. */
  const wordsOf = (error) => (error && error.word ? I18n.coded(error.word, error.params || {}) : error && error.message);
  /** A refusal's words: its coded message when the runner gave one, else its text (an adapter's, as it is). */
  const refusalWords = (refusal) => (refusal && refusal.word ? I18n.coded(refusal.word, refusal.params || {}) : refusal && refusal.message);

  /** A sentence of `text`: its first letter capitalised, a full stop at its end (coded words as they are: their keys' are sentences). */
  const sentence = (text) => {
    if (I18n.isCoded(text)) return I18n.sentence(text);
    const t = String(text).trim();
    if (t === '') return null;
    const s = t[0].toUpperCase() + t.slice(1);
    return /[.!?]$/.test(s) ? s : `${s}.`;
  };

  /**
   * Why a run ended as it did, in the shared pages' codes (`shared`, one of
   * `reasons`, else null) with what the extension adds that the shared line
   * can't say (`detail`, its own words coded, runner/i18n.js, else null): the
   * runner's codes mapped, an adapter's code the shared pages don't know said
   * once, in the detail, never twice. `message` is the refusal's own (what to
   * do: coded when the runner's, an adapter's text as it is).
   */
  function reasonOf(code, message, reasons) {
    if (code === null || code === undefined || code === '') return { shared: null, detail: message ? sentence(message) : null };
    const text = String(code);
    if (reasons.includes(text)) return { shared: text, detail: null };
    if (Object.prototype.hasOwnProperty.call(SHARED_AS, text)) return { shared: SHARED_AS[text], detail: message ? sentence(message) : null };
    if (SETUP.has(text)) return { shared: 'unavailable', detail: sentence(message || SETUP_TEXT[text] || text) };
    if (BY_ADAPTER_UPDATE.has(text)) return { shared: null, detail: I18n.coded('run_needs_update_because', { why: sentence(message || text) }) };
    // Not a code (a word or more with spaces): what went wrong, said as it is.
    if (/\s/.test(text)) return { shared: null, detail: sentence(message || text) };
    return { shared: null, detail: I18n.coded('run_adapter_said', { text }) };
  }

  /**
   * The accounts a run didn't read, each `{account, reason}`: the name the
   * run read for it (its `accounts` output), else null, never its id (an
   * account number at some sites); and what its site script said of it
   * (its problem and what to do), else null.
   */
  function problemsOf(report) {
    const named = new Map();
    for (const a of (report.outputs && report.outputs.accounts) || []) {
      if (a && typeof a.account_id === 'string' && typeof a.name === 'string' && a.name.trim() !== '') named.set(a.account_id, a.name.trim());
    }
    return ((report.result && report.result.accounts) || []).map((a) => ({
      account: named.has(a.account_id) ? named.get(a.account_id) : null,
      // Its own last full stop dropped: the line ends with one.
      reason: typeof a.reason === 'string' && a.reason.trim() !== '' ? a.reason.trim().replace(/\.+$/, '') || null : null,
    }));
  }

  /**
   * How a run's report ended, for its line: its status, its reason in the
   * shared pages' codes (`pages`' REASONS, vendor/ilconto/source-pages.js), and the
   * extension's own detail, which says only what the shared line doesn't
   * (the accounts a partial run didn't read, what to do), else null. Its
   * counts are the shared line's.
   */
  function ended(report, pages, name) {
    const reasons = pages.REASONS;
    if (report.skipped) return { status: 'skipped', reason: null, detail: sentence(report.skipped.words || report.skipped.message) };
    const { outcome } = report.result;
    const refusal = (report.result.refusals || []).find((r) => r.code === report.result.reason);
    if (outcome === 'failed' && Object.prototype.hasOwnProperty.call(STOPPED, report.result.reason)) {
      return stoppedOf(report.result.reason, refusal, name || (report.adapter && report.adapter.id) || '', reasons);
    }
    // The runner's own sentence for a reason that is one (runner/runs.js's `reason_words`), else the refusal's.
    const why = reasonOf(report.result.reason, refusal ? refusalWords(refusal) : (report.result.reason_words || null), reasons);
    switch (outcome) {
      case 'complete':
        return { status: 'complete', reason: null, detail: null };
      case 'partial': {
        // "Done, except: <account>: <its problem and fix>", each account by the name the run
        // read for it, never its id (the user's retest of 2026-12-19 read a partial run as done).
        const each = problemsOf(report).map(({ account, reason }) => {
          const label = account === null ? I18n.coded('run_account_unnamed') : account;
          if (reason === null) return label;
          const r = reasonOf(reason, null, reasons);
          return I18n.coded('run_account_problem', { account: label, why: r.shared === null ? reason : I18n.reason(r.shared) });
        });
        const except = each.length === 0 ? null : I18n.coded('run_done_except', { accounts: I18n.list(each, 'run_list_semicolon') });
        const detail = [except, why.detail].filter(Boolean);
        return { status: 'partial', reason: why.shared, detail: detail.length === 0 ? null : detail };
      }
      case 'signed_out':
        return { status: 'signed_out', reason: why.shared, detail: why.detail };
      case 'site_changed':
        return { status: 'site_changed', reason: why.shared, detail: [I18n.coded('run_needs_update'), why.detail].filter(Boolean) };
      default:
        return { status: 'failed', reason: why.shared, detail: why.detail };
    }
  }

  const add = (into, from, keys) => {
    for (const k of keys) into[k] = (into[k] || 0) + (from[k] || 0);
  };
  const GRANT_KEYS = ['grants_added', 'grants_updated', 'tranches_added', 'tranches_updated', 'tranches_unchanged', 'tranches_missing', 'invalid', 'unmapped_accounts'];
  const RECEIPT_KEYS = ['added', 'updated', 'unchanged', 'edited_here', 'not_yours', 'held', 'refused', 'documents_added'];
  const CLAIM_KEYS = ['added', 'updated', 'unchanged', 'resized', 'invalid'];
  /** The most claims Il Conto takes in one request (ADR-1393): more go in several. */
  const CLAIMS_MOST = 5000;

  /** What Il Conto's review batch did with its rows (ADR-1051), each kind counted. */
  const COUNT_KEYS = ['new', 'matched', 'filled_in', 'duplicates', 'refused', 'unmapped', 'waiting'];
  /** Why a source's rows wait for review, in plain words (Il Conto's `waiting_because`). */
  const WAITING_BECAUSE = {
    unreviewed_adapter: 'run_because_unreviewed_adapter',
    not_trusted: 'run_because_not_trusted',
    flagged: 'run_because_flagged',
    balance_differs: 'run_because_balance_differs',
    unchecked: 'run_because_unchecked',
    dropped: 'run_because_dropped',
    needs_answer: 'run_because_needs_answer',
    refused: 'run_because_refused',
  };
  const because = (code) => (Object.prototype.hasOwnProperty.call(WAITING_BECAUSE, code) ? I18n.coded(WAITING_BECAUSE[code]) : code);

  /**
   * A review batch's counts: its `counts`, or, from an Il Conto that gives
   * none, what its summary says. An older Il Conto's `new` also has the
   * rows it attached to a line already there (matched by another key than
   * their id, ADR-1269): those are `matched`, not new; `filled_in`, the
   * lines a row gave a field they lacked (a place, an original amount). A
   * newer one gives `matched` and `filled_in` itself, `new` without them.
   */
  function countsOf(answer) {
    const s = answer.summary || {};
    const n = (k) => s[k] || 0;
    const counts = answer.counts || {
      new: n('inserted') + n('attached') + n('replaced'),
      duplicates: n('duplicates'),
      refused: n('invalid') + n('forbidden'),
      unmapped: n('held'),
      waiting: n('review'),
      waiting_because: [],
    };
    // An Il Conto that splits them itself (`matched` and `filled_in` in its counts): its `new` excludes matched.
    if (typeof counts.matched === 'number') return { ...counts, filled_in: typeof counts.filled_in === 'number' ? counts.filled_in : n('filled_in') };
    const matched = Math.min(counts.new || 0, n('attached'));
    return { ...counts, new: (counts.new || 0) - matched, matched, filled_in: n('filled_in') };
  }

  /** What Il Conto did with a source's data, in one line (coded, runner/i18n.js). */
  function sentLine(sent) {
    const parts = [];
    const r = sent.records;
    if (r) {
      const n = COUNT_KEYS.reduce((sum, k) => sum + (r[k] || 0), 0);
      if (n > 0) {
        const why = r.waiting_because && r.waiting_because.length > 0 ? I18n.list(r.waiting_because.map(because), 'run_list_semicolon') : null;
        const rows = [
          I18n.coded('run_sent_new', { n: r.new }),
          ...(r.matched ? [I18n.coded('run_sent_matched', { n: r.matched })] : []),
          I18n.coded('run_sent_duplicates', { n: r.duplicates }),
          ...(r.filled_in ? [I18n.coded('run_sent_filled_in', { n: r.filled_in })] : []),
          r.waiting > 0 && why !== null ? I18n.coded('run_sent_waiting_because', { n: r.waiting, why }) : I18n.coded('run_sent_waiting', { n: r.waiting }),
        ];
        if (r.unmapped) rows.push(I18n.coded('run_sent_unmapped', { n: r.unmapped }));
        if (r.refused) {
          rows.push(sent.refused && sent.refused.length > 0
            ? I18n.coded('run_sent_refused_which', { n: r.refused, which: sent.refused.join(', ') })
            : I18n.coded('run_sent_refused', { n: r.refused }));
        }
        parts.push(I18n.list(rows, 'run_list_comma'));
      }
    }
    // The balances sent, and what Il Conto did with them: kept, riding the review, refused (a holdings snapshot
    // in another currency than its account's, ...) with its codes.
    if (sent.balances_sent) {
      const of = [I18n.coded('run_sent_balances_kept', { n: sent.balances })];
      if (sent.balances_review) of.push(I18n.coded('run_sent_balances_review', { n: sent.balances_review }));
      if (sent.balances_refused) of.push(I18n.coded('run_sent_balances_refused', { n: sent.balances_refused, which: sent.balance_codes.join(', ') }));
      parts.push(I18n.coded('run_sent_balances', { n: sent.balances_sent, parts: I18n.list(of, 'run_list_comma') }));
    }
    if (sent.grants) {
      parts.push(sent.grants.unmapped_accounts
        ? I18n.coded('run_sent_grants_unmapped', { added: sent.grants.grants_added, updated: sent.grants.grants_updated, unmapped: sent.grants.unmapped_accounts })
        : I18n.coded('run_sent_grants', { added: sent.grants.grants_added, updated: sent.grants.grants_updated }));
    }
    if (sent.receipts) {
      const rc = sent.receipts;
      const line = I18n.coded('run_sent_receipts', { added: rc.added, updated: rc.updated, unchanged: rc.unchanged });
      // Those waiting in the person's Inbox, those without a readable id, and the store's own documents
      // kept (Il Conto's ADR-1431, ADR-1454: counted apart from what became of the receipts themselves,
      // a document sent alone `unchanged`), said only when there are some (an Il Conto before them
      // answers none of them: none).
      const more = [];
      if (rc.held) more.push(I18n.codedPlural('run_sent_receipts_held', rc.held));
      if (rc.refused) more.push(I18n.codedPlural('run_sent_receipts_refused', rc.refused));
      if (rc.documents_added) more.push(I18n.codedPlural('run_sent_receipts_documents_added', rc.documents_added));
      parts.push(more.length === 0 ? line : I18n.list([line, ...more], 'run_list_comma'));
    }
    if (sent.claims) {
      const c = sent.claims;
      parts.push(I18n.coded(c.invalid ? 'run_sent_claims_invalid' : 'run_sent_claims', { added: c.added, updated: c.updated, unchanged: c.unchanged, invalid: c.invalid }));
    }
    if (typeof sent.network === 'string' && sent.network.startsWith('not kept')) {
      parts.push(I18n.coded('run_sent_network_not_kept', { why: sent.network_why || sent.network.slice('not kept: '.length) }));
    }
    return parts.length === 0 ? I18n.coded('run_sent_nothing') : I18n.coded('run_sent', { parts: I18n.list(parts, 'run_list_semicolon') });
  }

  /**
   * The exporter over `env`: { runner, server (runner/ilconto.js), formats,
   * activity (runner/activity.js: a run's network report), runtime, recipes,
   * bundled(), community, local (get/set), now() (ms), openTab(url),
   * sha256(text) (hex), uuid() (an export's id), packageOf({kind, id}) (the
   * SHA-256 of an adapter's package, as `sha256sum` lists its files) }.
   */
  function createExporter(env) {
    const { formats } = env;
    let state = { running: false, one: false, destinations: null, started_at: null, results: [] };
    let done = Promise.resolve();
    /** Set from the moment an export is asked for until it runs (or is refused). */
    let starting = false;
    /** The files of the export's (or the last one's) sources that read something, for "Save files". */
    const reports = new Map();

    async function kept() {
      return (await env.local.get(SOURCES))[SOURCES] || [];
    }

    /** The runs read for Il Conto that it hasn't taken yet, by source key (UNSENT). */
    async function unsentAll() {
      return (await env.local.get(UNSENT))[UNSENT] || {};
    }
    let unsentWrites = Promise.resolve();
    /** Changes the runs waiting to be sent with `fn(all)` (in place), one change after the other; false when storage refused it. */
    function changeUnsent(fn) {
      const done = unsentWrites.then(async () => {
        const all = await unsentAll();
        fn(all);
        await env.local.set({ [UNSENT]: all });
      });
      unsentWrites = done.catch(() => undefined);
      return done.then(() => true, () => false);
    }

    /**
     * What source `source`'s run read for Il Conto (`report`, ended as `end`
     * at `times`), kept until Il Conto takes it: the outputs and network
     * report the sending needs, the adapter's provenance and the manifest's
     * part of it (so it is sent the same way even once the adapter changed).
     * False when it couldn't be kept (too large for `storage.local`, or
     * storage refused it): then it is in the background's memory only.
     */
    async function keepUnsent(source, manifest, end, times, runSource, report, ran) {
      const held = {
        key: source.key,
        name: source.name || manifest.name,
        adapter: source.adapter,
        manifest: { id: manifest.id, name: manifest.name, countries: manifest.countries || [], institutions: manifest.institutions || [] },
        ...end,
        ...times,
        run_source: runSource,
        counts: (report.result && report.result.counts) || {},
        rows: rowsIn(report.outputs),
        report: { adapter: report.adapter, outputs: report.outputs || {}, network: report.network || null, ...(report.kept === undefined ? {} : { kept: report.kept }) },
        // How it ended, for its report to Il Conto (ranAs's: codes and names only).
        ran,
        why: null,
        code: null,
      };
      let size;
      try {
        size = JSON.stringify(held).length;
      } catch {
        return false;
      }
      if (size > UNSENT_CHARS) return false;
      return changeUnsent((all) => {
        all[source.key] = held;
      });
    }

    /** Why source `key`'s run kept to send again wasn't sent (`why`, coded, and its `code`). */
    const noteUnsent = (key, why, code) => changeUnsent((all) => {
      if (all[key]) Object.assign(all[key], { why: why || null, code: code || null });
    });
    /** Il Conto took source `key`'s run: nothing of it waits any more. */
    const forgetUnsent = (key) => changeUnsent((all) => {
      delete all[key];
    });

    /**
     * Where each store's first export starts (storeStartOf), by adapter id,
     * as Il Conto last said: asked once, then kept in this background until
     * an export of it reached Il Conto.
     */
    const starts = new Map();
    /** Whether Il Conto may be asked now: connected, and nothing runs (the guard holds the background's requests). */
    const mayAsk = async () => !starting && !state.running && env.runner.current === null && (await env.server.state()).connected;
    /** Il Conto may always be asked (between runs of an export, before the next one's guard). */
    const always = async () => true;
    /**
     * Where a first export of store `manifest` starts (`ask()`: whether Il
     * Conto may be asked now; `fresh`: asked again, not as last said), or
     * null: not a store, or not known.
     */
    async function startOf(manifest, ask, fresh = false) {
      if (!isStore(manifest)) return null;
      if (!fresh && starts.has(manifest.id)) return starts.get(manifest.id);
      if (!(await ask())) return null;
      const start = await storeStart(manifest);
      if (start !== null) starts.set(manifest.id, start);
      else starts.delete(manifest.id);
      return start;
    }
    /** Where store `manifest`'s export starts by what Il Conto says of it now (storeStartOf), or null: not known (said nothing of). */
    async function storeStart(manifest) {
      return startOfNewest(await storeKnown(manifest));
    }
    /** The newest day Il Conto has of store `manifest`, asked now (storeNewest's `{newest, basis}`), or null: not known. */
    async function storeKnown(manifest) {
      try {
        const takes = env.server.capabilities ? await env.server.capabilities() : [];
        return storeNewest(await env.server.known(manifest, ['receipts']), takes.includes(CAPABILITIES.knownDates));
      } catch {
        return null;
      }
    }
    /**
     * A week before the newest day Il Conto has of `manifest`'s data, asked
     * now (before the run's guard goes on), for a run that isn't its first
     * to Il Conto (startFor's `back`): a bank's (any adapter reading
     * accounts) the last day of its accounts there (lastDayOf, `GET
     * /api/v1/import/institutions`), a store's its newest purchase
     * (storeStartOf, `GET /api/v1/import/known`); null when Il Conto has
     * nothing of it; undefined when it didn't answer (an older Il Conto
     * without the route, or a question that failed), or can't say (a
     * claims adapter's: the import API lists no claims it has): the run
     * then starts as before. With it, `newest`: that day itself, to set
     * against what the source's exports delivered (lacks), undefined when
     * it can't be (a store's day from when Il Conto imported its receipts,
     * not when they were bought); and a bank's `accounts`, each account's
     * own last day (accountsIn's), to set against what was delivered to
     * each (lacksBy), undefined when Il Conto doesn't list them.
     */
    async function ilContoBack(manifest) {
      if (isStore(manifest)) {
        const known = await storeKnown(manifest);
        if (known === null) return { back: undefined, newest: undefined, accounts: undefined };
        return { back: known.newest === null ? null : sinceOf(known.newest), newest: known.basis === 'imported' ? undefined : known.newest, accounts: undefined };
      }
      if (!readsAccounts(manifest)) return { back: undefined, newest: undefined, accounts: undefined };
      const { last, accounts } = await accountsDays(manifest);
      return { back: last === null || last === undefined ? last : sinceOf(last), newest: last, accounts };
    }
    /**
     * The last day Il Conto has of bank `manifest`'s accounts, asked now
     * (lastDayOf, `GET /api/v1/import/institutions`): null when it has
     * nothing of them, undefined when it didn't answer.
     */
    async function accountsLastDay(manifest) {
      return (await accountsDays(manifest)).last;
    }
    /**
     * What Il Conto has of bank `manifest`'s accounts, asked now: `last`,
     * accountsLastDay's, and `accounts`, accountsIn's (undefined when it
     * didn't answer, or lists no accounts).
     */
    async function accountsDays(manifest) {
      let got;
      try {
        got = await env.server.institutions(manifest.institutions, countriesOf(manifest));
      } catch {
        return { last: undefined, accounts: undefined };
      }
      if (!Array.isArray(got)) return { last: undefined, accounts: undefined };
      const at = new Map(got.filter((i) => i && typeof i.domain === 'string').map((i) => [i.domain, isDay(i.last_day) ? i.last_day : null]));
      return { last: lastDayOf(manifest, at), accounts: accountsIn(manifest, got) };
    }
    /**
     * Whether a source's next export to Il Conto is its first, with no first
     * day chosen and not "Export everything again" (`everything`, until it
     * reached Il Conto): where it starts is Il Conto's to say.
     */
    const firstToIlConto = (source) => !(source.last && source.last.ilconto) && !source.from && source.everything !== true;
    /** The writes to the sources list, one after the other. */
    /** The sources removed here, for an undo: each key's source and its place in the list. */
    const removed = new Map();
    let writes = Promise.resolve();
    /**
     * Changes the sources list with `fn(list)` (it changes `list` in place,
     * or answers the list to keep; a throw keeps nothing), each change read
     * and written before the next one reads: the background's `ran()` and
     * the page's `saved()` (both destinations chosen) never drop each
     * other's change.
     */
    function change(fn) {
      const done = writes.then(async () => {
        const list = await kept();
        const out = fn(list);
        await env.local.set({ [SOURCES]: out === undefined ? list : out });
      });
      writes = done.catch(() => undefined);
      return done;
    }

    /** A source's adapter: its checked manifest (null if it is gone). */
    async function manifestOf(adapter) {
      try {
        if (adapter.kind === 'bundled') {
          const registry = await env.bundled();
          return Object.prototype.hasOwnProperty.call(registry, adapter.id) ? env.runtime.readManifest(registry[adapter.id].manifest) : null;
        }
        if (adapter.kind === 'community') {
          const local = await env.community.get(adapter.id);
          return local === undefined ? null : env.runtime.readManifest(local.manifest);
        }
        if (adapter.kind === 'recipe') return env.recipes.recipeManifest(adapter.entry);
      } catch {
        // A manifest that no longer reads is a source that is gone.
      }
      return null;
    }

    const keyOf = (kind, id) => `${kind}:${id}`;

    /**
     * What "Add sources" groups, finds and filters an adapter by (ADR-1350),
     * from its manifest as kept (`type`, its catalogue entry's, or null).
     */
    function facets(manifest, type = null) {
      const strings = (list) => (Array.isArray(list) ? list.filter((v) => typeof v === 'string') : []);
      const institutions = Array.isArray(manifest.institutions) ? manifest.institutions.filter((i) => i && typeof i === 'object') : [];
      const hosts = (Array.isArray(manifest.hosts) ? manifest.hosts : []).map((h) => (h && typeof h === 'object' ? h.host : h)).filter((h) => typeof h === 'string');
      const terms = [...institutions.flatMap((i) => [i.name, ...strings(i.aliases), i.domain]), ...hosts.map((h) => h.replace(/^\*\./, ''))];
      return { type, countries: strings(manifest.countries), outputs: strings(manifest.outputs), terms: [...new Set(terms.filter((v) => typeof v === 'string'))] };
    }

    /**
     * The adapter that runs for `adapter`: the person's repair of it while
     * they keep one (ADR-1181 decision 2: it takes the original's place), else itself.
     */
    async function inPlace(adapter) {
      if (!adapter || (adapter.kind !== 'bundled' && adapter.kind !== 'community')) return adapter;
      const repair = Object.entries(await env.community.all()).find(([, r]) => r.repairs && r.repairs.id === adapter.id);
      return repair === undefined ? adapter : { kind: 'community', id: repair[0] };
    }

    /**
     * A source as the sources page shows it: its own fields, and `row`, the
     * shared pages' input for its row (ADR-1041: what it is and reads, for
     * which countries, where it runs (the extension), its sign-in page, its
     * last run, whether it runs now).
     */
    async function view(source) {
      const manifest = await manifestOf(source.adapter);
      const name = manifest === null ? `${source.name} (no longer installed)` : manifest.name;
      const result = state.running ? state.results.find((r) => r.key === source.key) : undefined;
      const held = (await unsentAll())[source.key];
      return {
        key: source.key,
        kind: source.adapter.kind,
        adapter_id: manifest === null ? null : manifest.id,
        name,
        url: source.url,
        from: source.from || null,
        last: { ilconto: (source.last && source.last.ilconto) || null, files: (source.last && source.last.files) || null },
        // "Export everything again" pressed, its whole history not yet reached Il Conto (ADR-1052).
        again: source.everything === true,
        gone: manifest === null,
        // A store's first export to Il Conto: where it starts, by what Il Conto has of it.
        start: manifest !== null && firstToIlConto(source) ? await startOf(manifest, mayAsk) : null,
        // What a run read that Il Conto hasn't taken yet, kept to send again.
        unsent: held === undefined ? null : unsentView(held),
        row: {
          key: source.key,
          name,
          kind: source.adapter.kind === 'recipe' ? 'recipe' : 'adapter',
          outputs: (manifest && manifest.outputs) || [],
          countries: (manifest && manifest.countries) || [],
          places: ['extension'],
          sign_in_url: (manifest && manifest.sign_in_url) || source.url,
          // "Sign in" only after a run that ended signed out: here it only opens the site (usability finding #22).
          sign_in_when: 'signed_out',
          last_run: source.last_run || null,
          updating: result !== undefined && result.status === 'running',
        },
      };
    }

    /** A run kept to send again, as a page says it: when it ended, its rows, why it wasn't sent (coded, or null). */
    const unsentView = (held) => ({ at: held.ended_at, rows: held.rows, why: held.why || null, code: held.code || null });

    /**
     * Where a source's run starts: a tab of the person's open on its site
     * (an https page of one of its hosts), which the runner copies as the
     * popup's run does (its sessionStorage with it), never navigating it;
     * else its page in a new tab, never another site's tab. Of several, one
     * on its page's host first, then the one the person is on (active), then
     * the one they used last.
     */
    async function whereFrom(source, manifest) {
      let tabs = [];
      try {
        tabs = env.tabs ? await env.tabs() : [];
      } catch {
        // No tabs to look at: a new one.
      }
      const home = new URL(source.url).hostname;
      const on = (tab) => {
        try {
          const url = new URL(tab.url);
          return url.protocol === 'https:' && env.runtime.hostAllowed(manifest.hosts, url.hostname) ? url.hostname : null;
        } catch {
          return null;
        }
      };
      const rank = (t) => [on(t) === home ? 1 : 0, t.active === true ? 1 : 0, Number.isFinite(t.lastAccessed) ? t.lastAccessed : 0];
      const before = (a, b) => {
        const [x, y] = [rank(a), rank(b)];
        const i = x.findIndex((v, k) => v !== y[k]);
        return i < 0 ? 0 : y[i] - x[i];
      };
      const [tab] = tabs.filter((t) => typeof t.id === 'number' && on(t) !== null).sort(before);
      return tab === undefined ? { url: source.url } : { tabId: tab.id };
    }

    /**
     * What a source whose data didn't reach Il Conto says: the run failed,
     * as Il Conto's own browsers say it (`import_failed`, Il Conto's S-6),
     * or, when Il Conto didn't answer (refused, unreachable or too slow),
     * the shared pages' `unreachable` ("Il Conto didn't answer": it never
     * got the data, so it couldn't have failed to import it), with why in
     * the extension's words and its code (`send_code`, so a page can say
     * what to do in its own language); what it read is still its files.
     */
    function notSent(result, why, code) {
      const reason = code === 'unreachable' ? 'unreachable' : 'import_failed';
      Object.assign(result, { status: 'failed', reason, send_error: why, send_code: code || null });
    }

    /** One source's run, then its data out: its result line. */
    async function exportSource(source, destinations, stop) {
      const result = state.results.find((r) => r.key === source.key);
      result.status = 'running';
      // When its run began and ended (each try of a source waiting for a sign-in is a run of its own), for its
      // line's "running for" and its source run in Il Conto; what it does now, for the pinned line.
      let since = sinceFor(source, destinations);
      const startedAt = new Date(env.now()).toISOString();
      Object.assign(result, { started_at: startedAt, ended_at: null, reading: { step: null, since: since || null, rows: 0, news_at: startedAt } });
      // A report of this source's run kept for later is of an earlier try: this one says how it ends now.
      unreported.delete(source.key);
      const manifest = await manifestOf(source.adapter);
      if (manifest === null) {
        Object.assign(result, { status: 'failed', reason: 'gone', detail: I18n.coded('run_adapter_gone'), ended_at: new Date(env.now()).toISOString() });
        return;
      }
      // A claims adapter's run reads from the person's first day, else everything (isClaims): never from its
      // last export, nor from its institution's accounts in Il Conto (a bank's on the same domain, whose last
      // day says nothing of its claims: Canada Life benefits beside Canada Life's retirement accounts read 74
      // claims and sent none, 2026-12-22).
      if (isClaims(manifest)) {
        since = source.everything === true ? undefined : source.from || undefined;
        result.reading.since = since || null;
      // A store's first export to Il Conto in this browser: from a week before the newest Il Conto has of it
      // (asked now, before the run's guard goes on), as a bank's starts after its accounts' last day.
      } else if (since === undefined && destinations.ilconto && !destinations.files && firstToIlConto(source) && readsAccounts(manifest)) {
        // A bank's first export to Il Conto with no first day the person chose: the day after the last Il
        // Conto has of its accounts, asked now (not a day kept from when it was added, which goes stale);
        // from the start when it has none, or doesn't answer.
        const last = await accountsLastDay(manifest);
        if (typeof last === 'string') {
          since = dayAfter(last);
          result.reading.since = since;
        }
      } else if (since === undefined && destinations.ilconto && firstToIlConto(source)) {
        const start = await startOf(manifest, always);
        if (start !== null && start.day !== null) {
          since = start.day;
          result.reading.since = since;
        }
      } else if (since !== undefined && destinations.ilconto && !(source.from && since <= source.from)) {
        // Any later export to Il Conto: from earlier than its last export there only when Il Conto lacks
        // something its exports sent (a run undone in Il Conto, rows deleted there), so the days in between
        // are read again; else from its last export, however old its accounts' newest rows (a dormant
        // account's, which Bitstamp exports past 90 days only after a fresh code, 2026-12-23). Account by
        // account when Il Conto lists them: Bitstamp's newest row (a USD card purchase) set against the
        // earliest of its accounts' days went back every run (2026-12-24).
        const { back, newest, accounts } = await ilContoBack(manifest);
        const each = lacksBy(source.deliveredBy, accounts);
        const all = accounts === undefined ? newest : latestOf(accounts);
        const goBack = each === undefined ? (lacks(source.delivered, all) ? back : undefined)
          : each.behind ? (each.newest === null ? null : sinceOf(each.newest)) : undefined;
        since = startFor(since, goBack, source.from);
        result.reading.since = since || null;
      }
      let report;
      const adapter = await inPlace(source.adapter);
      try {
        // "Export now" on the side panel's tab runs on that tab (ADR-1002 decision 28); a source, on one of its site's.
        // A sign-in tab's copy runs behind it, the person kept where they sign in (ADR-1351).
        const where = source.tabId === undefined ? await whereFrom(source, manifest) : source.behind === true ? { tabId: source.tabId, behind: true } : { tabId: source.tabId };
        // The person's tab it ran from, if any: where a page its adapter names is opened at their press (pageToOpen).
        ranFrom.set(source.key, Number.isInteger(where.tabId) ? where.tabId : null);
        // What the adapter kept for the source (ADR-1002 decision 41), for a run that goes on from what Il Conto took.
        const kept = destinations.ilconto && source.last && source.last.ilconto && source.everything !== true ? source.kept : undefined;
        // What it cached of its site's own answers (2026-12-27): to every run of the source.
        const cached = source.cached;
        // What its Il Conto takes that the adapter reads more for (RUN_TAKES): asked now, before the run's guard holds the extension's own requests.
        const takes = destinations.ilconto && env.server.capabilities ? (await env.server.capabilities()).filter((c) => RUN_TAKES.has(c)) : [];
        report = await env.runner.start({ ...where, adapter, since, trigger: 'all', known: knows(source, destinations), ...(kept === undefined ? {} : { kept }), ...(cached === undefined ? {} : { cached }), ...(takes.length === 0 ? {} : { takes }) }, (p) => {
          result.progress = p;
          heard(result, p);
          // The run's own tab, for "Go to its tab" (ADR-1351); the person's own, for "Reading in your tab" (ADR-1002 decision 32).
          const run = env.runner.current;
          if (run && Number.isInteger(run.tabId)) result.tab_id = run.tabId;
          if (run) result.own_tab = run.ownTab === true;
        });
      } catch (error) {
        const why = reasonOf(error.code, wordsOf(error), formats.REASONS);
        Object.assign(result, { status: 'failed', reason: why.shared, detail: why.detail, tab_id: null, own_tab: false, ended_at: new Date(env.now()).toISOString() });
        // It couldn't run here: Il Conto hears of it, with the adapter as the source names it.
        if (destinations.ilconto && typeof manifest.version === 'string') {
          const about = { kind: adapter.kind, id: manifest.id, version: manifest.version };
          unreported.set(source.key, { key: source.key, about, manifest, network: null, times: { started_at: startedAt, ended_at: result.ended_at }, ran: ranAs(null, 'failed', error.code, state.one, since) });
        }
        return;
      }
      // Kept as the run ended, however it ended and whatever becomes of its export: the site's answers, not what Il Conto took.
      if (report.cached !== undefined) await cache(source.key, report.cached);
      const at = new Date(env.now()).toISOString();
      result.ended_at = at;
      result.tab_id = null;
      result.own_tab = false;
      const finish = ended(report, formats, manifest.name);
      Object.assign(result, { stopped: null, field: null }, finish, {
        // Signed out on a step-up (stepUpOf): signed in, asked for a code; no "Sign in" for it.
        step_up: stepUpOf(report) !== null,
        counts: (report.result && report.result.counts) || {},
        // The notice's words, coded (runner/runs.js), else its text; after a stop, the blocked hosts alone.
        notice: noticeLine(report, finish.stopped),
        // Its log, as the runtime let it through (names and counts, never a value), for whoever looks into the run.
        logs: [...(report.logs || [])],
      });
      const ran = report.skipped ? null : ranAs(report, result.status, report.result.reason, state.one, since);
      if (!READ.has(result.status)) {
        // Ended without reading (not paused by the person): Il Conto hears how, once it is over (runOne).
        if (destinations.ilconto && ran !== null) unreported.set(source.key, { key: source.key, about: report.adapter, manifest, network: report, times: { started_at: startedAt, ended_at: at }, ran });
        return report;
      }
      // Read. For Il Conto it runs on until Il Conto took it, never "complete" before (the operator's
      // finding of 2026-12-19); what it read is kept meanwhile, to send again if sending fails.
      const end = { status: result.status, reason: result.reason, detail: result.detail };
      if (destinations.ilconto) result.status = 'running';
      result.read = true;
      /** Not sent (`why`, coded, and its `code`): said, and why kept with what waits to be sent. */
      const unsent = async (why, code) => {
        notSent(result, why, code);
        if (result.unsent) {
          Object.assign(result.unsent, { why, code: code || null });
          await noteUnsent(source.key, why, code);
        }
        return report;
      };
      try {
        const runSource = formats.runSource(manifest.id, await env.sha256(manifest.id));
        const files = formats.files(report, manifest, at, runSource);
        // Its files count for its last export to files once saved, if the run was for files.
        reports.set(source.key, { files, at, counts: end.status === 'complete' && destinations.files });
        result.files = files.length;
        if (!destinations.ilconto) return report;
        const times = { started_at: startedAt, ended_at: at };
        result.unsent = (await keepUnsent(source, manifest, end, times, runSource, report, ran)) ? { at, rows: rowsIn(report.outputs), why: null, code: null } : null;
        // The connection stopped for a source before this one: not sent either.
        if (stop.error !== null) return unsent(stop.error, stop.code);
        // Sending, said as such meanwhile (145 receipts took Il Conto two minutes, 2026-12-19).
        result.reading = { ...result.reading, sending: true, news_at: new Date(env.now()).toISOString() };
        result.sent = await send(report, manifest, times, runSource, ran);
        result.sent_line = sentLine(result.sent);
        logSent(result, report.network);
        result.review_url = reviewUrl(await baseUrl(), result.sent.review_path);
      } catch (error) {
        // Whatever failed once the run read (its files, the sending) says so: never a silent "complete".
        if (!destinations.ilconto) {
          Object.assign(result, { status: 'failed', reason: null, detail: wordsOf(error) });
          return report;
        }
        if (STOPS.has(error.code)) Object.assign(stop, { error: wordsOf(error), code: error.code });
        return unsent(wordsOf(error), error.code);
      }
      // Il Conto took it: the run ends as it read, and nothing of it waits.
      Object.assign(result, end, { unsent: null });
      await forgetUnsent(source.key);
      starts.delete(manifest.id);
      if (took(result.sent)) await used(source.adapter, report.adapter);
      if (delivers(end.status, report.kept)) await exported(source.key, 'ilconto', at, result.sent.newest, result.sent.newest_by, report.kept);
      return report;
    }

    /**
     * The reports to Il Conto of runs that ended without reading (ADR-1391),
     * by source key, kept until the source is over: one signed out waits for
     * the person to sign in, and its report goes only once it stops waiting
     * (each try isn't a run of Il Conto's history). Then they are due, and
     * go between runs (`dueReports`, sent by `sendReports`), never during one.
     */
    const unreported = new Map();
    const dueReports = [];
    /** Source `key` is over: its report, if one waits, goes next. */
    const reportDue = (key) => {
      if (unreported.has(key)) dueReports.push(unreported.get(key));
      unreported.delete(key);
    };
    /** The address of the Il Conto connected now, or null. */
    const baseUrl = async () => (await env.server.state()).url || null;

    /**
     * The due reports, to an Il Conto that takes them (`import.source_runs`),
     * unless the connection stopped for the export (`stop`): each run as it
     * ended, with its network report (left out if Il Conto refuses it), and
     * where Il Conto shows it for the source's line. One Il Conto didn't take
     * changes nothing else.
     */
    async function sendReports(stop) {
      while (dueReports.length > 0) {
        const due = dueReports.shift();
        if (stop.error !== null) continue;
        try {
          const takes = env.server.capabilities ? await env.server.capabilities() : [];
          if (!takes.includes(CAPABILITIES.sourceRuns)) continue;
          const body = runReport(provenanceOf(due.about, due.manifest, takes), due.ran, due.times, {});
          const network = due.network === null ? null : networkOf(due.network, takes);
          let answer;
          try {
            answer = await env.server.sourceRun(network === null ? body : { ...body, network_report: network });
          } catch (error) {
            if (network === null || error.field !== 'network_report') throw error;
            answer = await env.server.sourceRun(body);
          }
          const result = resultOf(due.key);
          if (result !== undefined) result.review_url = reviewUrl(await baseUrl(), answer.review_path);
        } catch {
          // Not reported: its line says what it said.
        }
      }
    }

    /**
     * What Il Conto did with source `result`'s run (its sent line, the
     * balances sent and what became of each among it), in the run's log
     * too, in English as the log is: its result's, and the run's kept
     * record's (`network`, the run's record as it ended), so it is there
     * once the export's line is gone (the operator's Morgan Stanley run of
     * 2026-12-23 found no balance's outcome in the run's log). A run kept
     * from before a later one of its adapter leaves that one's log as it is.
     */
    function logSent(result, network) {
      const line = I18n.word(I18n.BASE, result.sent_line);
      result.logs = [...result.logs, line];
      if (env.runLog && network && network.adapter) env.runLog(network.adapter.id, network.started, line);
    }

    /** A source's line before its run: waiting, nothing read. */
    const blankResult = (key, name) => ({ key, name, status: 'waiting', reason: null, detail: null, read: false, counts: {}, files: 0, saved: false, sent: null, sent_line: null, send_error: null, send_code: null, unsent: null, notice: null, logs: [], tab_id: null, own_tab: false, waiting: false, step_up: false, page: null, started_at: null, ended_at: null, reading: null, review_url: null });

    /**
     * "Send again": what source `held.key`'s run read and Il Conto didn't
     * take (`held`, as UNSENT keeps it), sent as it was then, with no run of
     * the site; it ends as that run did once Il Conto took it, else failed
     * again with why, still kept.
     */
    async function resend(held) {
      const result = resultOf(held.key);
      const startedAt = new Date(env.now()).toISOString();
      Object.assign(result, { status: 'running', read: true, counts: held.counts || {}, started_at: startedAt, unsent: unsentView(held), reading: { step: null, since: null, rows: held.rows, news_at: startedAt, sending: true } });
      const end = { status: held.status, reason: held.reason || null, detail: held.detail || null };
      try {
        result.sent = await send(held.report, held.manifest, { started_at: held.started_at, ended_at: held.ended_at }, held.run_source, held.ran);
        result.sent_line = sentLine(result.sent);
        logSent(result, held.report.network);
        result.review_url = reviewUrl(await baseUrl(), result.sent.review_path);
      } catch (error) {
        notSent(result, wordsOf(error), error.code);
        Object.assign(result, { detail: end.detail, ended_at: new Date(env.now()).toISOString() });
        Object.assign(result.unsent, { why: wordsOf(error), code: error.code || null });
        await noteUnsent(held.key, wordsOf(error), error.code);
        await ran(held.key, result).catch(() => undefined);
        return;
      }
      Object.assign(result, end, { unsent: null, ended_at: new Date(env.now()).toISOString() });
      await forgetUnsent(held.key);
      starts.delete(held.manifest.id);
      try {
        if (took(result.sent)) await used(held.adapter, held.report.adapter);
        // Its last export to Il Conto: when the run that read it ended, as if it had been sent then.
        if (delivers(end.status, held.report.kept)) await exported(held.key, 'ilconto', held.ended_at, result.sent.newest, result.sent.newest_by, held.report.kept);
        await ran(held.key, result);
      } catch {
        // Sent: only its row's dates weren't kept.
      }
    }

    /** Whether Il Conto took something of a run: a batch of its records (kept or held for review), its grants or receipts. */
    const took = (sent) => sent.records !== null || sent.grants !== null || sent.receipts !== null || Boolean(sent.claims);

    /**
     * Adapter `adapter` ({kind, id}; `about`, the run's {id, version})
     * brought the person's data: Il Conto keeps it among theirs, which
     * "Add sources" opens on (Il Conto's ADR-1353). An Il Conto without the
     * route (404), or a failure, changes nothing of the run.
     */
    async function used(adapter, about) {
      try {
        await env.server.adapterUsed({ adapter_id: about.id, adapter_version: about.version, package_sha256: await env.packageOf(adapter) });
      } catch {
        // Not kept: "Add sources" ticks it by its other signals.
      }
    }

    /**
     * The person's adapters in their Il Conto (ADR-1353): by id, the last
     * day each brought data (`used`), and those they stopped suggesting
     * (`stopped`); null from an Il Conto without the route, or a failure.
     */
    async function yours() {
      try {
        const got = await env.server.adapters();
        if (got === null) return null;
        const last = new Map();
        for (const u of got.used) {
          if (!last.has(u.adapter_id) || u.last_used > last.get(u.adapter_id)) last.set(u.adapter_id, u.last_used);
        }
        return { used: last, stopped: new Set(got.stopped.map((x) => x.adapter_id)) };
      } catch {
        return null;
      }
    }

    /**
     * What source `key`'s adapter cached of its site's own answers
     * (`ctx.extension.cache`, ADR-1002 decision 41 as amended 2026-12-27),
     * `cached`, given to its next run: kept as its run ended, Il Conto
     * having taken the run or not, and through "Export everything again".
     */
    function cache(key, cached) {
      return change((list) => {
        const found = list.find((s) => s.key === key);
        if (found !== undefined) found.cached = cached;
      });
    }

    /**
     * Source `key` got everything since its run's day at `destination`, as
     * of `at`; for Il Conto, with `newest`, the newest day of a row it took
     * from that run (null: none), kept as what the source's exports
     * delivered there (`delivered`, the later of it and what earlier ones
     * did; lacks): from nothing on its first export, or after "Export
     * everything again"; not known while neither an earlier export (from
     * before it was kept) nor this one says. `newestBy` is the same day for
     * each account (`deliveredBy`, lacksBy's; from this export on, for a
     * source that kept none), and `kept` what the adapter kept for the
     * source (`kept`, given to its next run; the one before stays when it
     * kept none).
     */
    function exported(key, destination, at, newest = null, newestBy = {}, kept = undefined) {
      return change((list) => {
        const found = list.find((s) => s.key === key);
        if (found === undefined) return;
        if (destination === 'ilconto') {
          const fresh = found.everything === true || !(found.last && found.last.ilconto);
          const before = fresh ? null : found.delivered;
          const delivered = before === undefined ? (newest === null ? undefined : newest) : later(before, newest);
          if (delivered === undefined) delete found.delivered;
          else found.delivered = delivered;
          const by = { ...(fresh ? {} : found.deliveredBy) };
          for (const [id, day] of Object.entries(newestBy || {})) by[id] = later(by[id] || null, day);
          found.deliveredBy = by;
          if (kept !== undefined) found.kept = kept;
          else if (fresh) delete found.kept;
          delete found.everything;
        }
        found.last = { ...found.last, [destination]: at };
      });
    }

    /**
     * The adapter's provenance for Il Conto, of `about` (the run's {kind,
     * id, version}) and `manifest`, for a server that takes `takes`: with
     * the countries its manifest names, which Il Conto suggests for an
     * account it doesn't know yet (its ADR-1056): it has no pack of a
     * bundled adapter to read them from (Selfwealth's inbox row had none,
     * 2026-11-29). Only to a server that says it takes them: an older one
     * refuses the field, and with it the whole batch.
     */
    function provenanceOf(about, manifest, takes) {
      const countries = Array.isArray(manifest.countries) && takes.includes(CAPABILITIES.countries) ? manifest.countries : [];
      return {
        adapter_id: about.id,
        adapter_name: manifest.name,
        adapter_version: about.version,
        review: formats.review(about.kind),
        ...(countries.length > 0 ? { countries } : {}),
      };
    }

    /**
     * A run's network report (ADR-1037) for a server that takes `takes`,
     * or null: the site's own files as `own_files`, and the pages the
     * adapter opened as `navigation`, only to a server that lists each (an
     * older one refuses an unknown kind, `own_files`, 2026-11-29, and gets
     * the institution's own site and `fetch` instead); its blocked writes
     * by path only to one that lists them (an older one never knew them).
     */
    function networkOf(report, takes) {
      const kinds = { ownFiles: takes.includes(CAPABILITIES.ownFiles), navigation: takes.includes(CAPABILITIES.navigation) };
      const full = report.network && env.activity ? env.activity.report(report.network, kinds) : null;
      return full === null || takes.includes(CAPABILITIES.blockedWrites)
        ? full
        : { ...full, blocked: full.blocked.map(({ blocked_writes: _drop, ...host }) => host) };
    }

    /**
     * What a run read, to the person's Il Conto: rows and balances, grants,
     * receipts, each with the adapter's provenance, and the run's network
     * report (ADR-1037) once: with the batches (one export, so one source
     * run), else the grants, else after a receipts file. `times` is when
     * the run began and ended ({started_at, ended_at}): the batches and
     * receipts carry them to a server that takes them, and the receipts
     * file is dated by its end. `ran` is how it ended (ranAs): to a server
     * that takes run reports (`import.source_runs`, Il Conto's ADR-1391),
     * a run whose records nothing kept (it found nothing, or balances
     * alone) is reported alone, and a partial one after its batches, as
     * their export, so its source run ends as it did; `review_path` says
     * where Il Conto shows it.
     */
    async function send(report, manifest, times, runSource, ran) {
      const takes = env.server.capabilities ? await env.server.capabilities() : [];
      const provenance = provenanceOf(report.adapter, manifest, takes);
      const network = networkOf(report, takes);
      // Claims only to a server that takes them (ADR-1393): else nothing goes, and the run waits to be sent again.
      const { claims = [] } = report.outputs;
      if (claims.length > 0 && !takes.includes(CAPABILITIES.claims)) throw new ExportError('claims_not_taken', I18n.coded('error_claims_not_taken', { n: claims.length }));
      const sent = { newest: null, newest_by: {}, records: null, balances_sent: 0, balances: 0, balances_review: 0, balances_refused: 0, balance_codes: [], refused: [], review_run_ids: [], run_ids: [], source_run_ids: [], grants: null, receipts: null, network: network === null ? 'none' : null, review_path: null };
      /** A review path Il Conto answered: kept when it says more than the one kept (pathRank). */
      const at = (p) => {
        if (typeof p === 'string' && (sent.review_path === null || pathRank(p) < pathRank(sent.review_path))) sent.review_path = p;
      };
      /**
       * `body` sent by `post` with the run's report while nothing kept or
       * refused it yet (it goes once, with the run's first data); a report
       * Il Conto refuses (its `network_report`) doesn't fail what it came
       * with: that is sent again without it, and the report is "not kept".
       */
      async function reported(post, body) {
        if (sent.network !== null) return post(body);
        try {
          const answer = await post({ ...body, network_report: network });
          sent.network = 'kept';
          return answer;
        } catch (error) {
          if (error.field !== 'network_report') throw error;
          Object.assign(sent, { network: `not kept: ${error.message}`, network_why: wordsOf(error) });
          return post(body);
        }
      }
      /** Il Conto's codes for what it refused (`bad_date`, `currency_mismatch`, ...), each once in `codes`. */
      const refused = (results, codes) => {
        for (const r of results) {
          if ((r.status === 'invalid' || r.status === 'forbidden') && !codes.includes(r.code || r.status)) codes.push(r.code || r.status);
        }
      };
      // One export of the run: its batches are one source run (ADR-0996),
      // which the first one's report is kept with.
      const exportId = env.uuid();
      const reports = takes.includes(CAPABILITIES.sourceRuns) && ran !== undefined;
      /** The run's report, as their export (after its batches) or alone; its answer's review path kept when none said more. */
      const reportRun = async () => at((await reported(env.server.sourceRun, runReport(provenance, ran, times, { export: exportId }))).review_path);
      // When the run began and ended, only to a server that takes them (an older one refuses the fields, and the batch).
      const timed = takes.includes(CAPABILITIES.runTimes) ? times : {};
      // Each account's name on the site, with every batch (a batch keeps the names of the accounts it brought).
      const accounts = takes.includes(CAPABILITIES.accountNames) ? siteAccounts(report.outputs, takes.includes(CAPABILITIES.accountKinds)) : [];
      const named = accounts.length > 0 ? { accounts } : {};
      let batches = 0;
      let recorded = false;
      try {
        for (const batch of formats.reviewBatches(report, provenance, runSource)) {
          const answer = await reported(env.server.reviewBatch, { ...batch, export: exportId, ...timed, ...named });
          batches += 1;
          // Balances alone count no run in Il Conto.
          if (batch.records.length > 0) recorded = true;
          if (answer.source_run_id && !sent.source_run_ids.includes(answer.source_run_id)) sent.source_run_ids.push(answer.source_run_id);
          at(answer.review_path);
          sent.records ||= { waiting_because: [] };
          const counts = countsOf(answer);
          add(sent.records, counts, COUNT_KEYS);
          for (const code of counts.waiting_because || []) {
            if (!sent.records.waiting_because.includes(code)) sent.records.waiting_because.push(code);
          }
          // What became of each balance (Il Conto's ADR-1051 as built 2026-12-22, one result each): kept now,
          // riding the run that waits for review, or refused (said with Il Conto's codes, apart from the
          // records'). An older Il Conto answers only those of accounts nobody mapped and those it refused:
          // the others rode the run, counted kept.
          const { results } = answer.balances;
          const unkept = results.filter((b) => b.status !== 'kept');
          const review = unkept.filter((b) => b.status === 'review');
          const refusals = unkept.filter((b) => b.status === 'invalid' || b.status === 'forbidden');
          sent.balances_sent += batch.balances.length;
          sent.balances += batch.balances.length - unkept.length;
          sent.balances_review += review.length;
          sent.balances_refused += refusals.length;
          refused(answer.results, sent.refused);
          refused(refusals, sent.balance_codes);
          sent.newest = later(sent.newest, newestTaken(batch.records, answer.results));
          for (const [id, day] of Object.entries(newestTakenBy(batch.records, answer.results))) sent.newest_by[id] = later(sent.newest_by[id] || null, day);
          if (answer.review_run_id) sent.review_run_ids.push(answer.review_run_id);
          if (answer.run_id) sent.run_ids.push(answer.run_id);
        }
        const { grants = [], receipts = [] } = report.outputs;
        if (grants.length > formats.LIMITS.grants) {
          throw new ExportError('too_many_grants', I18n.coded('error_too_many_grants', { n: grants.length, most: formats.LIMITS.grants }));
        }
        // The records' run the grants and receipts came with: that run's review lists them, and keeps the report.
        const withRun = sent.review_run_ids[0] || sent.run_ids[0] || null;
        const from = withRun === null ? {} : { with_run: withRun };
        if (grants.length > 0) {
          // The report only when the records' run didn't keep it: else it would be the grants' run's too.
          const imported = await reported(env.server.grants, { rows: grants, provenance, run_source: runSource, ...from });
          recorded = true;
          sent.grants = {};
          add(sent.grants, imported, GRANT_KEYS);
        }
        // Benefit claims, as grants go (the report with the first, if nothing kept it yet).
        for (let i = 0; i < claims.length; i += CLAIMS_MOST) {
          const imported = await reported(env.server.claims, { rows: claims.slice(i, i + CLAIMS_MOST), provenance, run_source: runSource, ...from });
          recorded = true;
          sent.claims ||= {};
          add(sent.claims, imported, CLAIM_KEYS);
        }
        const query = {
          run_source: runSource,
          adapter_id: provenance.adapter_id,
          adapter_name: provenance.adapter_name,
          adapter_version: provenance.adapter_version,
          adapter_review: provenance.review,
          ...from,
          ...timed,
        };
        for (const file of formats.receiptFiles(receiptsFor(receipts, takes), formats.receiptSource(manifest), times.ended_at)) {
          const imported = await env.server.receipts(file, query);
          recorded = true;
          sent.receipts ||= {};
          add(sent.receipts, imported, RECEIPT_KEYS);
          at(imported.review_path);
          // A receipts file has no room for the report: sent after, with the
          // file's own run, unless the records' or grants' run kept it (or
          // Il Conto refused it) already.
          if (sent.network === null && imported.run_id) {
            try {
              await env.server.network(imported.run_id, network);
              sent.network = 'kept';
            } catch (error) {
              Object.assign(sent, { network: `not kept: ${error.message}`, network_why: wordsOf(error) });
            }
          }
        }
        // Its receipts, by the day each was bought: Il Conto answers no result of each.
        if (sent.receipts !== null) sent.newest = later(sent.newest, newestDay(receipts));
      } catch (error) {
        // Il Conto took some of its batches, then not the rest: their run ended failed, said with Il Conto's code.
        if (reports && batches > 0) {
          ran = { ...ran, outcome: 'failed', reason: codeOf(error.code), accounts_failed: [] };
          await reportRun().catch(() => undefined);
        }
        throw error;
      }
      // Nothing kept a run of it (it found nothing, or balances alone), or it ended partial after its batches: reported.
      // A partial run that sent only receipts or grants isn't: their runs take no export to join (Il Conto's ADR-1391).
      // A report Il Conto didn't take changes nothing of what it did take.
      if (reports && (!recorded || (ran.outcome !== 'complete' && batches > 0))) await reportRun().catch(() => undefined);
      return sent;
    }

    /**
     * Running source `result`'s adapter said `progress`: what it does now,
     * and news of it (the pinned line says when there has been none for a while).
     */
    function heard(result, progress) {
      if (!result.reading) return;
      result.reading.step = stepOf(progress);
      result.reading.news_at = new Date(env.now()).toISOString();
    }

    /** The source running now: how many rows its run read so far (news when it changed), from the runner's run. */
    function freshen() {
      const run = env.runner.current;
      // A run in the person's own tab, known from its start (waiting for the page, it tells no progress yet): that tab is
      // the one to keep open. Any other run's tab comes with its progress (a sign-in's try keeps its sign-in tab meanwhile).
      const going = state.results.find((r) => r.status === 'running');
      if (run && going !== undefined && run.ownTab === true) {
        going.own_tab = true;
        if (Number.isInteger(run.tabId)) going.tab_id = run.tabId;
      }
      const result = state.results.find((r) => r.status === 'running' && r.reading);
      if (!run || result === undefined) return;
      const rows = rowsIn(run.outputs);
      if (rows !== result.reading.rows) Object.assign(result.reading, { rows, news_at: new Date(env.now()).toISOString() });
    }

    /**
     * Every open page of the extension is told an export started or ended
     * (`env.changed`, the background's), whichever page or window started
     * it: each then follows its state (the operator's finding of 2026-12-20,
     * a panel that missed an export started elsewhere). What it says never
     * stops the export.
     */
    function told() {
      if (!env.changed) return;
      Promise.resolve().then(() => env.changed({ started_at: state.started_at, running: state.running })).catch(() => {});
    }

    const snapshot = () => {
      freshen();
      return JSON.parse(JSON.stringify(state));
    };

    function filesOf(key) {
      const last = reports.get(key);
      if (last === undefined) throw new ExportError('no_files', I18n.coded('error_no_files'));
      return last.files;
    }
    const contentOf = (file) => (file.text === undefined ? file.base64 : file.text);

    /** Source `key`'s run ended as `result` says: its last run, for its row. */
    function ran(key, result) {
      return change((list) => {
        const found = list.find((s) => s.key === key);
        if (found !== undefined) found.last_run = { at: new Date(env.now()).toISOString(), outcome: result.status, reason: result.reason || null };
      });
    }

    /**
     * "Export now" of `adapter` ({kind, id}) on the person's tab `tabId` at
     * `url` (ADR-1002 decision 28): its source when it is one (so its next
     * run carries on from this one), else one kept for this export only,
     * from as far back as the adapter goes; either runs on that tab as it is.
     */
    async function hereSource({ tabId, url, adapter }, all) {
      const kind = adapter && (adapter.kind === 'bundled' || adapter.kind === 'community') ? adapter.kind : null;
      const manifest = kind === null ? null : await manifestOf({ kind, id: adapter.id });
      if (manifest === null) throw new ExportError('adapter_unknown', I18n.coded('error_no_adapter'));
      if (!Number.isInteger(tabId)) throw new ExportError('tab_gone', I18n.coded('error_tab_closed'));
      const key = keyOf(kind, manifest.id);
      const stored = all.find((s) => s.key === key);
      const source = stored || { key, adapter: { kind, id: manifest.id }, url: String(url), name: manifest.name, from: null, last: { ilconto: null, files: null } };
      return { ...source, tabId };
    }

    /**
     * What serves the page at `url` (the side panel's tab, ADR-1002
     * decision 28): each bundled or installed adapter whose hosts hold its
     * https page, with whether it is a source already and that source's
     * last run. None off such a page.
     */
    async function here(url, { plain = false } = {}) {
      let page = null;
      try {
        page = new URL(String(url));
      } catch {
        // Not a page's address: nothing serves it.
      }
      if (page === null || page.protocol !== 'https:') return { host: null, adapters: [] };
      const sources = await kept();
      const candidates = [
        ...Object.entries(await env.bundled()).map(([id, a]) => ({ kind: 'bundled', id, manifest: a.manifest })),
        ...Object.entries(await env.community.all()).map(([id, a]) => ({ kind: 'community', id, manifest: a.manifest, repairs: a.repairs || null })),
      ];
      const adapters = [];
      const held = plain ? {} : await unsentAll();
      // Asked once, and only when a store needs it.
      let may = null;
      const ask = async () => (may ??= mayAsk());
      // A repair takes its original's place (ADR-1181 decision 2): the original says so.
      const repairs = new Map(candidates.filter((c) => c.kind === 'community' && c.repairs).map((c) => [c.repairs.id, c.id]));
      for (const c of candidates) {
        let manifest;
        try {
          manifest = env.runtime.readManifest(c.manifest);
        } catch {
          continue;
        }
        if (!env.runtime.hostAllowed(manifest.hosts, page.hostname)) continue;
        const key = keyOf(c.kind, manifest.id);
        const source = sources.find((s) => s.key === key);
        const entry = { kind: c.kind, id: manifest.id, key, name: manifest.name, source: source !== undefined, last_run: (source && source.last_run) || null, replaced_by: repairs.get(manifest.id) || null };
        if (!plain) {
          // What its run read that Il Conto hasn't taken yet; a store's first export to Il Conto, where it starts.
          entry.unsent = held[key] === undefined ? null : unsentView(held[key]);
          entry.start = source === undefined || firstToIlConto(source) ? await startOf(manifest, ask) : null;
        }
        adapters.push(entry);
      }
      return { host: page.hostname, adapters };
    }

    /** An https page's address, or null. */
    function httpsPage(url) {
      try {
        const page = new URL(String(url));
        return page.protocol === 'https:' ? page : null;
      } catch {
        return null;
      }
    }

    /** The person's tabs on an https page, of window `windowId` when one is given. */
    async function openTabs(windowId) {
      let tabs = [];
      try {
        tabs = env.tabs ? await env.tabs() : [];
      } catch {
        // No tabs to look at: none open.
      }
      const inWindow = (t) => windowId === undefined || windowId === null || t.windowId === windowId;
      return tabs.filter((t) => typeof t.id === 'number' && inWindow(t) && httpsPage(t.url) !== null);
    }

    /** Each adapter's last run in this browser (runner/activity.js's records), by its id. */
    async function lastRuns() {
      const got = (await env.local.get(env.activity.KEY))[env.activity.KEY];
      return (got && got.runs) || {};
    }
    const ranHere = (runs, id) => Boolean(runs[id] && runs[id].ended);

    /** The countries `manifest` names, as Il Conto is asked about them: sorted, each once. */
    const countriesOf = (manifest) => [...new Set(manifest.countries || [])].sort();

    /**
     * The institutions of `manifests` (those reading accounts) the person
     * has accounts with in their Il Conto (`GET /api/v1/import/institutions`,
     * Il Conto's ADR-1352): for each manifest, by domain, the last day it
     * has of them, or null. Asked once per opening of the checklist, once
     * for the adapters of the same countries (a name is found only in
     * them: another country's "Vanguard" isn't this one's); an Il Conto
     * without the route (an older one), or a question that fails, says
     * none, and the checklist ticks as before it.
     */
    async function accountsAt(manifests) {
      const groups = new Map();
      for (const manifest of manifests.filter(readsAccounts)) {
        const key = countriesOf(manifest).join(',');
        if (!groups.has(key)) groups.set(key, new Map());
        for (const i of manifest.institutions) groups.get(key).set(`${i.domain}=${[i.name, ...(i.aliases || [])].join('|')}`, i);
      }
      const found = new Map();
      try {
        for (const [key, asked] of groups) {
          const got = await env.server.institutions([...asked.values()], key === '' ? [] : key.split(','));
          found.set(key, new Map(got.map((i) => [i.domain, i.last_day || null])));
        }
      } catch {
        found.clear();
      }
      return (manifest) => found.get(countriesOf(manifest).join(',')) || new Map();
    }

    /**
     * The sources of the export going on that wait for the person to sign
     * in (ADR-1351), in the order they asked: each with its tab of the
     * person's, its manifest's hosts, its end as it was (signed out), and
     * whether that tab loaded a page of its hosts since it was last tried.
     */
    let waiting = [];
    /** The person's tab each source's last run started from (its copy's, or their own), by key; null for a tab the run opened. */
    const ranFrom = new Map();
    /**
     * Why a source waiting for a page no longer waits, in its own words, by a sign-in's: after a
     * partial run (the rest not read), or after a site check stopped it before it read (nothing read).
     */
    const PAGE_SAID = {
      partial: { run_skipped_by_you: 'run_page_skipped', run_sign_in_closed: 'run_page_closed' },
      signed_out: { run_skipped_by_you: 'run_page_none_skipped', run_sign_in_closed: 'run_page_none_closed' },
    };
    /** Wakes the export while it waits for a sign-in, a skip or a stop. */
    let wake = () => {};
    const resultOf = (key) => state.results.find((r) => r.key === key);

    /**
     * What the banner and the source's line say while it waits: its name,
     * its place in the export; "in this tab" where it waits on the person's
     * own tab (an adapter that runs there, ADR-1002 decision 39).
     */
    function waitingWords(key) {
      const result = resultOf(key);
      const w = waiting.find((x) => x.source.key === key);
      const at = { name: result.name, position: state.results.indexOf(result) + 1, total: state.results.length };
      // A page to load: the adapter's own words of what to do, its page's button, and that it carries on once it loads
      // (reading the rest after a partial run; everything after a site check that stopped it before it read).
      if (w !== undefined && w.page) return I18n.coded(w.ended.status === 'partial' ? 'run_waiting_page' : 'run_waiting_page_none', { ...at, reason: w.page.reason.replace(/[.\s]+$/, ''), page: w.page.title });
      // A step-up: the adapter's own words of what to do, and Run again (the site's dialog loads no page).
      if (w !== undefined && w.stepUp) return I18n.coded('run_waiting_step_up', { ...at, reason: w.stepUp.replace(/[.\s]+$/, '') });
      return I18n.coded(w !== undefined && w.own ? 'run_waiting_sign_in_here' : 'run_waiting_sign_in', at);
    }

    /** Why waiting source `w` waits, as the shared line says it: a sign-in's `needs_you` ("to sign in"); a step-up's none, its words saying it. */
    const waitReason = (w) => (w.stepUp || w.page ? null : 'needs_you');

    /** Waiting source `w`'s banner: its words, Run again on a step-up's, its page's button on a page's (none before it has a tab). */
    const bannerOf = (w) => (w.tabId === null ? Promise.resolve() : env.banner(w.tabId, waitingWords(w.source.key), Boolean(w.stepUp), w.page ? w.page.title : null).catch(() => {}));

    /** The first source waiting: its tab to the front, with its banner. */
    async function frontWaiting() {
      const [first] = waiting;
      if (first === undefined || first.tabId === null) return;
      await env.front(first.tabId).catch(() => {});
      await bannerOf(first);
    }

    /**
     * Source `source` ended signed out: it waits. Its sign-in page (its
     * manifest's `sign_in_url`, else its page) opens in a tab of the
     * person's, in front when no other waits before it; a run in the
     * person's own tab (`report.own_tab`, its id) waits on that tab and
     * opens none, as its site may end the session when a second tab of it
     * loads (BMO's did, the operator's run of 2026-12-21; ADR-1002 decision 39).
     */
    async function askSignIn(source, result, report) {
      const manifest = await manifestOf(source.adapter);
      const own = report !== undefined && Number.isInteger(report.own_tab);
      // A step-up asks for a code on the site's page, signed in: its page, not its sign-in page.
      const stepUp = stepUpOf(report);
      const tab = own ? { id: report.own_tab } : await env.signInTab((!stepUp && manifest && manifest.sign_in_url) || source.url, waiting.length === 0);
      waiting.push({ source, tabId: tab.id, own, stepUp, page: null, hosts: manifest.hosts, ended: { status: result.status, reason: result.reason, detail: result.detail }, loaded: false, trying: false, skipped: undefined });
      Object.assign(result, { status: 'waiting', reason: stepUp ? null : 'needs_you', detail: waitingWords(source.key), tab_id: tab.id, waiting: true, step_up: Boolean(stepUp) });
      if (waiting.length === 1) await frontWaiting();
    }

    /**
     * The page source `source`'s run `report` (its line `result`) asks to
     * have loaded in the person's tab (pageOf), when it waits for it: a
     * partial run only when Il Conto alone took it, counted as delivered
     * (ADR-1005 decision 16), so the run after the load reads only what it
     * missed, else null and it ends partial as before; a run a site check
     * stopped before it read (signed out) whatever the destinations, as
     * nothing was read or sent: the run after the load reads what this one
     * would have (ADR-1005 decision 17, amended 2026-12-25).
     */
    async function pageToOpen(source, result, report) {
      const partial = result.status === 'partial' && state.destinations.ilconto && !state.destinations.files && result.sent && delivers('partial', report && report.kept);
      if (!partial && result.status !== 'signed_out') return null;
      const manifest = await manifestOf(source.adapter);
      return manifest === null ? null : pageOf(report, (host) => env.runtime.hostAllowed(manifest.hosts, host));
    }

    /**
     * Source `source`'s run ended partial, sent (or a site check stopped it
     * before it read), and its adapter names `page` to load in the person's
     * tab before it reads the rest, or anything (pageToOpen): it
     * waits, on that tab (its own, or the one its run copied), until the
     * person presses "Open <page>" there or in its line (`openPage`), or
     * loads a page of its hosts in it themselves; that load runs it again
     * (`tabLoaded`). Nothing loads before: a run whose tab it opened itself
     * waits on none, and the press opens the page in a new tab.
     */
    async function askPage(source, result, report, page) {
      const manifest = await manifestOf(source.adapter);
      const own = report !== undefined && Number.isInteger(report.own_tab);
      const tabId = own ? report.own_tab : Number.isInteger(source.tabId) ? source.tabId : ranFrom.get(source.key) ?? null;
      waiting.push({ source, tabId, own, stepUp: null, page, hosts: manifest.hosts, ended: { status: result.status, reason: result.reason, detail: result.detail }, loaded: false, trying: false, skipped: undefined });
      Object.assign(result, { status: 'waiting', reason: null, tab_id: tabId, waiting: true, step_up: false, page: page.title });
      result.detail = waitingWords(source.key);
      if (waiting.length === 1) await frontWaiting();
    }

    /**
     * Waiting source `w` is done waiting (`said`: why it was skipped, with
     * what its signed-out run said, else its run read): its banner gone,
     * the next to the front when it was first, unless all stop (`front`
     * false). One waiting for a page after a partial run ends as that run
     * did (partial, its part sent), with why it no longer waits; one a
     * site check stopped before it read is skipped, as a sign-in's is.
     */
    async function doneWaiting(w, said, front = true) {
      const first = waiting[0] === w;
      waiting = waiting.filter((x) => x !== w);
      // It stopped waiting signed out: Il Conto hears its last try's end. Due at once, before anything is
      // awaited: the export may end meanwhile (its last source no longer waits), and sends the due reports then.
      if (said !== undefined) reportDue(w.source.key);
      const result = resultOf(w.source.key);
      result.waiting = false;
      result.step_up = false;
      result.page = null;
      if (said !== undefined) {
        // One waiting for a page: why in its own words (a skip or a closed tab, not while it waited for a sign-in).
        const why = (w.page && PAGE_SAID[w.ended.status] && PAGE_SAID[w.ended.status][said]) || said;
        const detail = w.ended.detail ? I18n.list([I18n.coded(why), w.ended.detail]) : I18n.coded(why);
        // After a partial run it ends as that run did (its part sent); stopped before it read, skipped as a sign-in's is.
        const partial = Boolean(w.page) && w.ended.status === 'partial';
        Object.assign(result, { status: partial ? w.ended.status : 'skipped', reason: partial ? w.ended.reason : null, detail, tab_id: null });
        await ran(w.source.key, w.ended);
      }
      if (w.tabId !== null) await env.banner(w.tabId, null).catch(() => {});
      if (first && front) await frontWaiting();
    }

    /** Source `source`'s run, waiting for the person when its site signed them out (not "Export now", which runs on their tab). */
    async function runOne(source, destinations, stop) {
      const report = await exportSource(source, destinations, stop);
      const result = resultOf(source.key);
      // Partial, or stopped before it read, until a page of its site loads in the person's tab: it waits
      // for that load ("Export now" too, on its tab), never asking to sign in.
      const page = state.stopped ? null : await pageToOpen(source, result, report);
      if (page === null && result.status === 'signed_out' && source.tabId === undefined && !state.stopped) {
        await askSignIn(source, result, report);
        return;
      }
      if (page !== null) {
        await askPage(source, result, report, page);
        return;
      }
      reportDue(source.key);
      await ran(source.key, result);
    }

    /** Whether tab `tabId` is still open (open, where the browser can't tell). */
    async function tabOpen(tabId) {
      if (!env.tabs) return true;
      try {
        return (await env.tabs()).some((t) => t.id === tabId);
      } catch {
        return true;
      }
    }

    /** Waiting source `w`'s tab loaded a page of its hosts: run again from that tab; still signed out, it waits on. */
    async function tryAgain(w, destinations, stop) {
      w.loaded = false;
      w.trying = true;
      const before = unreported.get(w.source.key);
      /** A try that ran nothing of its own (its tab had left its page, or closed): the report is still the signed-out try's. */
      const keepReport = () => (before === undefined ? unreported.delete(w.source.key) : unreported.set(w.source.key, before));
      // After a page's wait, the source as its runs left it (a partial one delivered, with the part to read again), not as the export began.
      const stored = w.page ? (await kept()).find((s) => s.key === w.source.key) : undefined;
      const report = await exportSource({ ...(stored || w.source), tabId: w.tabId, behind: true }, destinations, stop);
      w.trying = false;
      const result = resultOf(w.source.key);
      // Its tab closed while it tried, before the browser said so: the try failed on it, and it is skipped as closed.
      if (result.status === 'failed' && w.skipped === undefined && !(await tabOpen(w.tabId))) w.skipped = 'run_sign_in_closed';
      // Skipped (or its tab closed) while it tried, still signed out or failing on its closed tab: skipped now.
      if ((result.status === 'signed_out' || result.status === 'failed') && w.skipped !== undefined) {
        if (result.status === 'failed') keepReport();
        await doneWaiting(w, w.skipped);
        return;
      }
      // Its tab was no longer on the page that loaded when the try read it (the site sent it on to a
      // sign-in page elsewhere, or it was closing, no longer an https page, before the browser said it
      // closed): nothing ran, so it waits on, for its tab's next page of its hosts or its close.
      if (result.status === 'failed' && report !== undefined && OFF_THE_PAGE.has(report.result && report.result.reason)) {
        Object.assign(result, { status: 'waiting', reason: waitReason(w), detail: waitingWords(w.source.key), tab_id: w.tabId, step_up: Boolean(w.stepUp) });
        keepReport();
        return;
      }
      if (result.status === 'signed_out' && !state.stopped) {
        // Asked again: its page still (a site check before it read), a step-up, or now a sign-in (its words and banner follow).
        const page = w.skipped !== undefined ? null : await pageToOpen(w.source, result, report);
        w.page = page;
        w.stepUp = page === null ? stepUpOf(report) : null;
        Object.assign(result, { status: 'waiting', reason: waitReason(w), detail: waitingWords(w.source.key), tab_id: w.tabId, step_up: Boolean(w.stepUp), page: page === null ? null : page.title });
        if (waiting[0] === w) await bannerOf(w);
        return;
      }
      // Partial again for want of its page (its new part sent): it waits for the page again, with what this run said.
      const page = state.stopped || w.skipped !== undefined ? null : await pageToOpen(w.source, result, report);
      if (page !== null) {
        Object.assign(w, { page, stepUp: null, ended: { status: result.status, reason: result.reason, detail: result.detail } });
        Object.assign(result, { status: 'waiting', reason: null, detail: waitingWords(w.source.key), tab_id: w.tabId, waiting: true, step_up: false, page: page.title });
        if (waiting[0] === w) await bannerOf(w);
        return;
      }
      await doneWaiting(w);
      reportDue(w.source.key);
      await ran(w.source.key, result);
    }

    /** Waiting source `w` skipped (`said`, why): at once, or once the try going on ends. */
    async function skipWaiting(w, said) {
      if (w.trying) {
        w.skipped = said;
        return;
      }
      await doneWaiting(w, said);
      wake();
    }

    /**
     * The export's sources, one run at a time: a waiting source whose tab
     * loaded first, else the next; with only waiting ones left, until one
     * loads, is skipped, or the person stops it all.
     */
    async function exportThese(list, destinations) {
      const stop = { error: null, code: null };
      const queue = [...list];
      try {
        while (!state.stopped && (queue.length > 0 || waiting.length > 0)) {
          const ready = waiting.find((w) => w.loaded);
          if (ready !== undefined) await tryAgain(ready, destinations, stop);
          else if (queue.length > 0) await runOne(queue.shift(), destinations, stop);
          else await new Promise((resolve) => { wake = resolve; });
          // Between runs: Il Conto hears of those over that read nothing.
          await sendReports(stop);
        }
      } finally {
        // Stopped: those left are skipped, said so.
        for (const w of [...waiting]) await doneWaiting(w, 'run_stopped_by_you', false);
        for (const source of queue) Object.assign(resultOf(source.key), { status: 'skipped', reason: null, detail: I18n.coded('run_stopped_by_you') });
        await sendReports(stop);
        unreported.clear();
        state.running = false;
        state.ended_at = new Date(env.now()).toISOString();
        told();
      }
    }

    /**
     * The keys of the sources of `list` likely to ask the person to sign in
     * (ADR-1351): signed out last time, or no tab of theirs open on its site.
     */
    async function likelyToAsk(list) {
      const tabs = await openTabs();
      const asks = new Set();
      for (const source of list) {
        const manifest = await manifestOf(source.adapter);
        const open = manifest !== null && tabs.some((t) => env.runtime.hostAllowed(manifest.hosts, httpsPage(t.url).hostname));
        if ((source.last_run && source.last_run.outcome === 'signed_out') || (manifest !== null && !open)) asks.add(source.key);
      }
      return asks;
    }

    /** `list` with those likely to ask for a sign-in first, each part in its order (ADR-1351). */
    async function signInsFirst(list) {
      const asks = await likelyToAsk(list);
      return [...list.filter((s) => asks.has(s.key)), ...list.filter((s) => !asks.has(s.key))];
    }

    return {
      SOURCES,
      get running() {
        return starting || state.running;
      },

      /** The person's sources, as the export page lists them. */
      async sources() {
        return Promise.all((await kept()).map(view));
      },

      here,

      /**
       * The adapters a source may be added for: bundled and local ones, with
       * their default page ("Add sources", ADR-1350). With `suggest`, each
       * says why it is ticked, if it is (`why`): it brought the person's
       * data before (`yours`, with the last day, `last_used`: Il Conto's
       * ADR-1353; the signals after it count only for an adapter that
       * hasn't), a tab of the person's open
       * on its site in window `windowId` (its page that tab's, `open`), an
       * account the person has with one of its institutions in their Il
       * Conto (`account`, Il Conto's ADR-1352), receipts their Il Conto has
       * from its stores (`receipts`), or a run of it in this browser (`ran`);
       * else `why` is null; one the person stopped suggesting is ticked by
       * nothing and says so (`stopped`). Il Conto is asked only connected, and while
       * nothing runs, as the guard then holds the background's requests.
       * Each also says where its first export would start (`from`): the day
       * after the last Il Conto has of its accounts, else null (everything).
       * Every choice has what the checklist groups, finds and filters it by
       * (ADR-1350): its `countries`, `outputs`, its catalogue `type` (null
       * for one without, which the page tells from its outputs) and `terms`,
       * its institutions' names, aliases and domains and its hosts.
       */
      async choices({ windowId, suggest = false } = {}) {
        const taken = new Set((await kept()).map((s) => s.key));
        const out = [];
        for (const [id, a] of Object.entries(await env.bundled())) {
          if (!taken.has(keyOf('bundled', id))) out.push({ kind: 'bundled', id, name: a.manifest.name, url: startPage(a.manifest), ...facets(a.manifest, a.type), manifest: a.manifest });
        }
        for (const [id, a] of Object.entries(await env.community.all())) {
          if (!taken.has(keyOf('community', id))) out.push({ kind: 'community', id, name: `${a.manifest.name} (local)`, url: startPage(a.manifest), ...facets(a.manifest), manifest: a.manifest });
        }
        const plain = ({ manifest: _manifest, ...c }) => c;
        if (!suggest) return out.map(plain);
        const tabs = await openTabs(windowId);
        const runs = await lastRuns();
        const ask = !starting && !state.running && env.runner.current === null && (await env.server.state()).connected;
        const read = (c) => {
          try {
            return env.runtime.readManifest(c.manifest);
          } catch {
            // A manifest that no longer reads: offered, never ticked.
            return null;
          }
        };
        const manifests = out.map(read);
        const atOf = ask ? await accountsAt(manifests.filter((m) => m !== null)) : () => new Map();
        const mine = ask ? await yours() : null;
        return Promise.all(out.map(async (c, n) => {
          const manifest = manifests[n];
          const choice = { ...plain(c), why: null, from: null };
          if (manifest === null) return choice;
          const at = atOf(manifest);
          choice.from = firstDay(manifest, at);
          // A store's: where its first export starts, by the receipts Il Conto has of it.
          choice.start = ask ? await startOf(manifest, always, true) : null;
          const tab = tabs.find((t) => env.runtime.hostAllowed(manifest.hosts, httpsPage(t.url).hostname));
          if (mine !== null && mine.stopped.has(c.id)) return { ...choice, stopped: true };
          if (mine !== null && mine.used.has(c.id)) return { ...choice, url: tab === undefined ? choice.url : tab.url, why: 'yours', last_used: mine.used.get(c.id) };
          if (tab !== undefined) return { ...choice, url: tab.url, why: 'open' };
          if (readsAccounts(manifest) && manifest.institutions.some((i) => at.has(i.domain))) return { ...choice, why: 'account' };
          // A store's receipts in Il Conto (`GET /api/v1/import/known`, its ids only, ADR-1350).
          if (choice.start !== null && choice.start.basis !== 'nothing') return { ...choice, why: 'receipts' };
          return ranHere(runs, manifest.id) ? { ...choice, why: 'ran' } : choice;
        }));
      },

      /** "Stop suggesting this" (ADR-1353): adapter `id` no longer suggested to the person, in their Il Conto. */
      stopSuggesting: (id) => env.server.stopSuggesting(id),

      /** "Suggest again", and the stop's Undo: adapter `id` suggested again. */
      suggestAgain: (id) => env.server.suggestAgain(id),

      /**
       * Adds a source: `adapter` ({kind, id}, or a recipe {kind, entry})
       * starting on `url`, on its hosts; its first export from the day
       * `from` (YYYY-MM-DD), if given: a day the person chose, kept as the
       * lower bound of every export but "Export everything again". A day
       * Il Conto would say is never kept here (it goes stale: ADR-1005
       * decision 13): each export asks Il Conto again.
       */
      async add(adapter, url, from) {
        const manifest = adapter && typeof adapter === 'object' ? await manifestOf(adapter) : null;
        if (manifest === null) throw new ExportError('adapter_unknown', I18n.coded('error_no_adapter'));
        let page;
        try {
          page = new URL(String(url));
        } catch {
          page = null;
        }
        if (page === null || page.protocol !== 'https:' || !env.runtime.hostAllowed(manifest.hosts, page.hostname)) {
          throw new ExportError('url_invalid', I18n.coded('error_start_page', { hosts: hostNames(manifest).join(', ') }));
        }
        if (from !== undefined && from !== null && from !== '' && !(/^\d{4}-\d{2}-\d{2}$/.test(from) && !Number.isNaN(Date.parse(from)))) {
          throw new ExportError('date_invalid', I18n.coded('error_first_day'));
        }
        const key = keyOf(adapter.kind, manifest.id);
        const stored = adapter.kind === 'recipe' ? { kind: 'recipe', entry: adapter.entry } : { kind: adapter.kind, id: manifest.id };
        const added = { key, adapter: stored, url: page.href, name: manifest.name, from: from || null, last: { ilconto: null, files: null } };
        await change((list) => [...list.filter((s) => s.key !== key), added]);
        return view(added);
      },

      /**
       * "Export everything again" (ADR-1052): forgets source `key`'s last
       * exports, so its next run reads everything the site gives (the
       * person's first day aside, amended 2026-12-21) and sends its whole
       * history, until that reached Il Conto; Il Conto drops what it
       * already has. Not while an export goes on.
       */
      async again(key) {
        if (starting || state.running) throw new ExportError('busy', I18n.coded('error_busy'));
        let found;
        await change((list) => {
          found = list.find((s) => s.key === key);
          if (found === undefined) throw new ExportError('no_source', I18n.coded('error_no_source'));
          found.last = { ilconto: null, files: null };
          // Its whole history, a store's too: not from what Il Conto has of it; what its adapter kept counted afresh.
          found.everything = true;
          delete found.delivered;
          delete found.deliveredBy;
          delete found.kept;
        });
        return view(found);
      },

      /**
       * Removes source `key`, kept aside (in this background, until it
       * starts again) so the person can undo it (`restore`): its page,
       * first day and last exports, in its place in the list.
       */
      async remove(key) {
        const held = (await unsentAll())[key];
        await change((list) => {
          const at = list.findIndex((s) => s.key === key);
          if (at >= 0) removed.set(key, { source: list[at], at, held });
          return list.filter((s) => s.key !== key);
        });
        reports.delete(key);
        // What waited to be sent goes with it (back with an undo).
        if (held !== undefined) await forgetUnsent(key);
      },

      /** Puts back source `key` as it was before it was removed here (its view), or says it can't. */
      async restore(key) {
        const gone = removed.get(key);
        if (gone === undefined) throw new ExportError('restore_gone', I18n.coded('error_restore_gone'));
        removed.delete(key);
        await change((list) => {
          const out = list.filter((s) => s.key !== key);
          out.splice(Math.min(gone.at, out.length), 0, gone.source);
          return out;
        });
        if (gone.held !== undefined) {
          await changeUnsent((all) => {
            all[key] = gone.held;
          });
        }
        return view(gone.source);
      },

      /** The export going on, or the last one: each source's result. */
      state: snapshot,

      /**
       * Exports every source (or those `keys` name) to the destinations
       * chosen: Il Conto (`ilconto`, once connected), files (`files`).
       * Answers at once; `state()` follows it. The files of the export
       * before it are let go.
       */
      async start({ keys, ilconto, files, here }) {
        // Taken before anything is awaited: a second "Export all" meanwhile is refused.
        if (starting || state.running) throw new ExportError('busy', I18n.coded('error_busy'));
        if (env.runner.current !== null) throw new ExportError('busy', I18n.coded('error_adapter_running'));
        if (!ilconto && !files) throw new ExportError('no_destination', I18n.coded('error_no_destination'));
        starting = true;
        try {
          if (ilconto && !(await env.server.state()).connected) throw new ExportError('not_connected', I18n.coded('error_not_connected'));
          const all = await kept();
          let list = keys === undefined ? all : all.filter((s) => keys.includes(s.key));
          if (here !== undefined) list = [await hereSource(here, all)];
          if (list.length === 0) throw new ExportError('no_sources', I18n.coded('error_no_sources'));
          if (here === undefined) list = await signInsFirst(list);
          const names = await Promise.all(list.map(view));
          reports.clear();
          state = {
            running: true,
            stopped: false,
            // A run of one source asked for alone (its row's "Run", or "Export now"), not "Export all".
            one: (keys !== undefined || here !== undefined) && list.length === 1,
            destinations: { ilconto: Boolean(ilconto), files: Boolean(files) },
            started_at: new Date(env.now()).toISOString(),
            results: names.map((v) => blankResult(v.key, v.name)),
          };
          waiting = [];
          done = exportThese(list, state.destinations);
          told();
        } finally {
          starting = false;
        }
        return snapshot();
      },

      /**
       * "Send again" (the operator's finding of 2026-12-19): sends what
       * source `key`'s run read and Il Conto didn't take, kept in this
       * browser, without running the site again. Followed as an export of
       * that one source to Il Conto; answers at once.
       */
      async sendAgain(key) {
        if (starting || state.running) throw new ExportError('busy', I18n.coded('error_busy'));
        if (env.runner.current !== null) throw new ExportError('busy', I18n.coded('error_adapter_running'));
        starting = true;
        try {
          if (!(await env.server.state()).connected) throw new ExportError('not_connected', I18n.coded('error_not_connected'));
          const held = (await unsentAll())[key];
          if (held === undefined) throw new ExportError('nothing_unsent', I18n.coded('error_nothing_unsent'));
          state = {
            running: true,
            stopped: false,
            one: true,
            destinations: { ilconto: true, files: false },
            started_at: new Date(env.now()).toISOString(),
            results: [blankResult(key, held.name)],
          };
          waiting = [];
          done = resend(held).finally(() => {
            state.running = false;
            state.ended_at = new Date(env.now()).toISOString();
            told();
          });
          told();
        } finally {
          starting = false;
        }
        return snapshot();
      },

      /**
       * What "Save files" saves of source `key`'s last run that read
       * something: each file's name, type, encoding (`text` or `base64`)
       * and number of parts, each part then asked for alone (`filePart`).
       */
      files(key) {
        return filesOf(key).map((f) => ({ name: f.name, type: f.type, encoding: f.text === undefined ? 'base64' : 'text', parts: Math.max(1, Math.ceil(contentOf(f).length / PART_CHARS)) }));
      },

      /** Part `part` of file `index` of source `key`'s files: its text, or its base64. */
      filePart(key, index, part) {
        const file = filesOf(key)[index];
        if (file === undefined || !Number.isInteger(part) || part < 0) throw new ExportError('no_file', I18n.coded('error_no_file'));
        return contentOf(file).slice(part * PART_CHARS, (part + 1) * PART_CHARS);
      },

      /**
       * Source `key`'s files of the export started at `startedAt` were saved:
       * not saved again when the page opens again, and, from a complete run
       * for files, its last export to files.
       */
      async saved(key, startedAt) {
        const last = reports.get(key);
        const result = state.results.find((r) => r.key === key);
        if (last === undefined || state.started_at !== startedAt || result === undefined) return;
        result.saved = true;
        if (last.counts) await exported(key, 'files', last.at);
      },

      /**
       * Opens source `key`'s sign-in page in a tab of the person's own, to
       * sign in there: its manifest's `sign_in_url` (ADR-1037, Il Conto's
       * ADR-1015), else the page its runs start on.
       */
      async signIn(key) {
        const source = (await kept()).find((s) => s.key === key);
        if (source === undefined) throw new ExportError('no_source', I18n.coded('error_no_source'));
        // Waiting on the person's own tab: that tab to the front, never a second one of its site.
        const own = waiting.find((w) => w.source.key === key && w.own);
        if (own !== undefined) {
          await env.front(own.tabId);
          return;
        }
        const manifest = await manifestOf(source.adapter);
        await env.openTab((manifest && manifest.sign_in_url) || source.url);
      },

      /**
       * How many of the sources (all, or those `keys` name) will likely ask
       * the person to sign in (ADR-1351): said before Export all starts.
       */
      async signIns(keys) {
        const all = await kept();
        const list = keys === undefined ? all : all.filter((s) => keys.includes(s.key));
        return { asks: (await likelyToAsk(list)).size, of: list.length };
      },

      /**
       * Tab `tabId` loaded `url`: a source waiting on it tries again once
       * it shows a page of its adapter's hosts (never on a timer); the
       * first waiting shows its banner again on each page.
       */
      tabLoaded(tabId, url) {
        const w = waiting.find((x) => x.tabId === tabId);
        if (w === undefined) return;
        if (waiting[0] === w) bannerOf(w);
        const page = httpsPage(url);
        if (page === null || !env.runtime.hostAllowed(w.hosts, page.hostname)) return;
        w.loaded = true;
        wake();
      },

      /** Tab `tabId` closed: a source waiting on it is skipped. */
      async tabClosed(tabId) {
        const w = waiting.find((x) => x.tabId === tabId);
        if (w === undefined) return;
        await skipWaiting(w, 'run_sign_in_closed');
      },

      /** "Skip this one": source `key` stops waiting, skipped; the export carries on. */
      async skip(key) {
        const w = waiting.find((x) => x.source.key === key);
        if (w === undefined) throw new ExportError('not_waiting', I18n.coded('error_not_waiting'));
        await skipWaiting(w, 'run_skipped_by_you');
      },

      /**
       * "Run again" of source `key`, waiting on a step-up: its run again from its tab, as a page load
       * of its hosts would (the site's confirmation is a dialog on its page, which loads none). Never
       * on a timer: only when the person asks.
       */
      async retry(key) {
        const w = waiting.find((x) => x.source.key === key);
        if (w === undefined || !w.stepUp) throw new ExportError('not_waiting', I18n.coded('error_not_waiting'));
        w.loaded = true;
        wake();
      },

      /**
       * "Open <page>" of source `key`, waiting for a page of its site (pageOf): that page in the tab it
       * waits on, in front (a new tab of the person's when its run opened its own), at the person's
       * press only; its load then runs the source again, as any page of its hosts loaded there does.
       * Only the page pageOf let through (an https page of its adapter's hosts), never one the press names.
       */
      async openPage(key) {
        const w = waiting.find((x) => x.source.key === key);
        if (w === undefined || !w.page) throw new ExportError('not_waiting', I18n.coded('error_not_waiting'));
        if (w.tabId === null) {
          const tab = await env.signInTab(w.page.url, true);
          w.tabId = tab.id;
          resultOf(key).tab_id = tab.id;
          return;
        }
        await env.openIn(w.tabId, w.page.url);
        await env.front(w.tabId).catch(() => {});
      },

      /** "Stop": nothing more starts; what runs now ends, those waiting or left are skipped. */
      stop() {
        if (!state.running) return;
        state.stopped = true;
        wake();
      },

      /** "Skip this one", "Stop" or a step-up's "Run again" on the banner of tab `tabId`: heard only from a waiting source's tab. */
      async fromBanner(tabId, what) {
        const w = waiting.find((x) => x.tabId === tabId);
        if (w === undefined) return;
        if (what === 'retry' && w.stepUp) await this.retry(w.source.key);
        if (what === 'open' && w.page) await this.openPage(w.source.key);
        if (what === 'skip') await skipWaiting(w, 'run_skipped_by_you');
        if (what === 'stop') this.stop();
      },

      /** "Go to its tab": source `key`'s tab (the one it waits on, or its run's own) to the front. */
      async front(key) {
        const result = resultOf(key);
        if (result === undefined || !Number.isInteger(result.tab_id)) throw new ExportError('no_tab', I18n.coded('error_no_tab'));
        await env.front(result.tab_id);
      },

      /** Resolves once the export going on has ended (tests). */
      settled: () => done,

    };
  }

  return { SOURCES, UNSENT, CHANGED, UNSENT_CHARS, CAPABILITIES, RUN_TAKES, delivers, stepUpOf, pageOf, PAGE_TITLE_CHARS, MAX_ACCOUNTS, siteAccounts, failedAccounts, ranAs, runReport, reviewUrl, storeStartOf, isStore, isClaims, readsAccounts, ROWS, problemsOf, receiptsFor, stepOf, OVERLAP_DAYS, startFor, lacks, lacksBy, latestOf, accountsIn, newestTaken, newestTakenBy, lastDayOf, PART_CHARS, WAITING_BECAUSE, BY_ADAPTER_UPDATE, STOPPED, ExportError, sinceOf, sinceFor, knows, startPage, reasonOf, ended, countsOf, sentLine, createExporter };
});
