// Il Conto extension: the domains of a run, as the person sees them (ADR-1002,
// decision 14; the user's request of 2026-11-25).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// While a run goes on, every domain it reached and every one the guard
// refused is counted here: the host, whether each request was a read or a
// write (by its method, or the guard's verdict), how many, and the first and
// last time. Nothing else: no path, no query, no body, no header. The
// counts are the whole run's, never one script's: nothing tells the page's
// requests from the adapter's (ADR-1002), so the domains don't say who sent
// what. A request of the adapter's own the runtime refused (a host its
// manifest doesn't declare) never left: the runtime says so, and it counts
// as blocked.
//
// Apart from them, the adapter's own requests (ADR-1037, Il Conto's
// ADR-1031): each `ctx.fetch` and `ctx.download`, as the background
// brokered it once answered or failed (runner/runs.js: the runtime's word,
// `Host.network.requested`, only says which segments held a secret), by
// method, host and path, with its status and size; checked again here (one
// of the manifest's hosts, a method, a path cut before its query, a segment
// holding a header the run captured withheld, then cut to PATH), at most
// REQUESTS a run, the rest counted. Never
// a query value, a body, a header or a token. `report` gives a run's record
// as Il Conto's network report, which the export sends with what the run
// read.
//
// A run's record groups as the person reads it:
// - Contacted: the allowed domains reached during the run, with their counts;
// - Not contacted: the adapter's allowed domains nothing reached;
// - Blocked: what the guard refused, with counts and whether any was a write.
// A contacted domain the manifest doesn't declare is one the guard let the
// page's own files come from (ADR-1002 decision 29: scripts, style sheets,
// images and fonts under the institutions' registrable domains, `own_domains`),
// said as "The site's own files (<domain>)"; the page's timing counts its
// files there as contacted reads when webRequest can't see the host. One of
// the manifest's third parties the site can't run without (decision 31: its
// scripts, and its reads where it may) is said as "Allowed by the adapter:
// <its purpose>", with what it may when something of it was blocked.
// And says what each domain is otherwise: the institution's own site (under one of
// the adapter's institutions' registrable domains, with the host's purpose
// when the manifest gives one), what the adapter's manifest says it is for
// (the host's own `purpose`, ADR-1009, else its declared third party's:
// `purposeOf`), the
// owner and kind of a domain in a known list (none is bundled: no
// maintained list's licence allows it, ADR-1002), or that it is none of
// those. A blocked host the manifest lists as known blocked (ADR-1011's
// `known_blocked`) says its note instead, first: the background keeps it
// with the host (the runtime's `knownNote`), as it stays blocked. A blocked
// write the manifest knows the page sends (its `known_page_writes`) is kept
// with its host as that entry, its method, URL as written, note and count:
// it stays blocked and fails nothing (ADR-1011's amendment of 2026-11-27).
// Each blocked write (a method but a read, or what the guard judged one),
// and each write of the adapter's the runtime refused, is also kept with its
// host by method and path, whether its URL had a query (never the query),
// whether the runtime refused it, and how many times (ADR-1002 decision 27,
// 2026-11-29): the path checked and withheld as a request's, at most
// BLOCKED_WRITES a host, the rest counted with the host only.
// Nothing
// is looked up outside the browser unless the person asks who owns a
// domain (runner/rdap.js, decision 17). In Firefox, a contacted host's TLS
// certificate's organisation, as the guard saw it.
//
// The background keeps the last run of each adapter (`storage.local`, KEY);
// the toolbar popup, the side panel and the adapters page show them
// (runner/activity-ui.js).
//
// While the person browses a supported site (ADR-1021: a page on a site an
// installed adapter's institutions or hosts name, as the pause knows it),
// with no run: each tab's domains, as webRequest's observing listeners and
// the page's own timing (runner/watch.js) see them, each host of a page
// from one of the two, chosen once: allowed (the site's adapters' hosts; a
// request the guard holds, the running adapter's), outside the list (not
// blocked: outside a run the list only explains), or blocked (a request
// the guard holds, by the guard's own scope), each with its counts and
// first and last time. Kept per tab in `storage.session`
// (BROWSING) while it stays on the site, cleared when it leaves or closes,
// and nothing on a paused site; never a path, query or header.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoActivity = api;
})(globalThis, () => {
  'use strict';

  /** Where the background keeps the last run of each adapter. */
  const KEY = 'ilconto.activity';
  /** The most domains a run's record keeps in each of its lists. */
  const HOSTS = 200;
  /** The most of the adapter's own requests a run's record keeps (Il Conto's MAX_REQUESTS). */
  const REQUESTS = 500;
  /** The longest path a request keeps, in characters: a longer one is cut, ending with CUT. */
  const PATH = 512;
  const CUT = '\u2026';
  /** The most log lines a run's record keeps, and the longest one, in characters (cut, ending with CUT). */
  const LOGS = 200;
  const LOG_LINE = 1000;
  /** The most blocked writes a blocked host keeps by method and path (Il Conto's MAX_BLOCKED_WRITES). */
  const BLOCKED_WRITES = 50;
  /** What stands for a path segment that held a token. */
  const WITHHELD = '{withheld}';
  /** A method, as Il Conto's report takes one. */
  const METHOD = /^[A-Z]{1,16}$/;
  /** A host, as a request's URL gives it. */
  const HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
  const READS = ['GET', 'HEAD', 'OPTIONS'];
  /** The extension's words (runner/i18n.js), in the page's language: what a domain is is worded where it is shown. */
  const t = () => globalThis.IlContoI18n.words(globalThis.IlContoI18n.here());
  /** What a domain in none of the adapter's lists is, with no known list bundled (its key). */
  const UNLISTED = 'activity_what_unlisted';
  /** What a contacted host the guard let the page's own files come from is (decision 29). */
  const OWN_FILES = (domain) => t()('activity_what_own_files', { domain });
  /** What a declared third party the guard let the page fetch from is (decision 31). */
  const ALLOWED = (purpose) => t()('activity_what_allowed', { purpose });
  /** A third party's grants (ADR-1002 decision 31) as words: "scripts", "style sheets and fonts", ... */
  const MAY_WORDS = { scripts: 'activity_may_scripts', styles: 'activity_may_styles', fonts: 'activity_may_fonts', images: 'activity_may_images', reads: 'activity_may_reads' };
  const mayList = (may) => {
    const words = ['scripts', 'styles', 'fonts', 'images', 'reads'].filter((m) => may.includes(m)).map((m) => t()(MAY_WORDS[m]));
    return words.length === 1 ? words[0] : t()('activity_and', { list: words.slice(0, -1).join(', '), last: words.at(-1) });
  };
  const MAY_TEXT = (may) => t()('activity_its', { what: mayList(may) });
  /** What a domain a known list doesn't hold is (its key). */
  const UNKNOWN = 'activity_what_unknown';

  /** Whether `host` is `domain` or under it. */
  const under = (host, domain) => host === domain || host.endsWith(`.${domain}`);

  /** A manifest's third party as a record keeps it: its domain, purpose and what it may (decision 31: `scripts` unless it says). */
  const partyOf = (t) => ({ domain: t.domain, purpose: t.purpose, may: Array.isArray(t.may) ? [...t.may] : ['scripts'] });

  /** Whether a manifest host (`bank.example`, `*.bank.example`) covers `host`, as the guard holds it. */
  function covers(pattern, host) {
    return pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;
  }

  /** A manifest host as a domain (`*.bank.example` is `bank.example`'s). */
  const domainOf = (pattern) => (pattern.startsWith('*.') ? pattern.slice(2) : pattern);

  /** A manifest host's pattern: a string, or `{host, purpose}` (ADR-1009). */
  const hostName = (entry) => (typeof entry === 'string' ? entry : entry.host);

  /**
   * `asked` as a run keeps a request's path: from its `/`, cut before a
   * query or fragment, at most PATH characters (a longer one cut, ending
   * with CUT); null when it doesn't start with `/` (Il Conto's
   * `network::path`).
   */
  function reportPath(asked) {
    const path = bare(asked);
    return path === null ? null : cut(path);
  }

  /** `asked` from its `/`, cut before a query or fragment; null when it doesn't start with `/`. */
  function bare(asked) {
    const text = String(asked);
    const end = text.search(/[?#]/);
    const path = end < 0 ? text : text.slice(0, end);
    return path.startsWith('/') ? path : null;
  }

  /** `text` at most LOG_LINE characters, as a log line is kept: a longer one cut, ending with CUT. */
  function logLine(text) {
    const chars = [...String(text)];
    return chars.length <= LOG_LINE ? chars.join('') : `${chars.slice(0, LOG_LINE - 1).join('')}${CUT}`;
  }

  /** `path` at most PATH characters: a longer one cut, ending with CUT. */
  function cut(path) {
    const chars = [...path];
    return chars.length <= PATH ? path : `${chars.slice(0, PATH - 1).join('')}${CUT}`;
  }

  /**
   * `path` with each segment `held` says holds a secret, as written or
   * percent-decoded, withheld; the whole path when a secret spans its
   * segments (a base64 token holds `/`), so no segment shows it alone (Il
   * Conto's `domains::withhold`).
   */
  function withhold(path, held) {
    const holds = (text) => {
      let decoded = text;
      try {
        decoded = decodeURIComponent(text);
      } catch {
        // Kept as written: a lone `%` is no escape.
      }
      return held(text) || held(decoded);
    };
    if (!holds(path)) return path;
    const shown = path.split('/').map((segment) => (segment !== '' && holds(segment) ? WITHHELD : segment)).join('/');
    return holds(shown) ? `/${WITHHELD}` : shown;
  }

  /** The purposes a manifest gives its hosts: [{host, purpose}] (a pattern each). */
  const hostPurposes = (manifest) => manifest.hosts
    .filter((h) => typeof h !== 'string' && typeof h.purpose === 'string')
    .map((h) => ({ host: h.host, purpose: h.purpose }));

  /**
   * The counts of one run, kept as the guard and the agent see requests.
   * `about` is the run's adapter ({kind, id, version}); `now()` answers ms.
   * `onChange()` is called after each change (the background keeps the
   * record live while the run goes on). `knownNote(host)` answers the note
   * the manifest gives a known blocked host, or undefined (the runtime's
   * `knownNote` on the run's manifest, ADR-1011). `held(text)` says whether
   * a blocked write's path holds a secret the run captured (withheld).
   */
  function createRecorder(manifest, about, { now, onChange = () => {}, knownNote = () => undefined, held = () => false }) {
    const started = now();
    const contacted = new Map();
    const blocked = new Map();
    // Hosts the guard let a request through to that the person's network refused (guard.js's NETWORK_ERRORS).
    const refusedNet = new Map();
    // Hosts past HOSTS in a list, counted only (once each).
    const past = new Set();
    // The adapter's own requests, in the order they were answered.
    const requests = [];
    let requestsMore = 0;
    // The adapter's log, as the runtime let it through (names and counts, never a value), and the run's own lines.
    const logs = [];
    let logsMore = 0;
    let outcome = null;
    // Firefox: the organisation each contacted host's certificate names (decision 17).
    const certificates = new Map();
    // The hosts the page's own timing lists, which the guard blocked out of webRequest's sight.
    let page = [];
    // The page's own files it lists, which the guard let through (decision 29), and their domains.
    let files = [];
    let ownDomains = [];
    let ended = null;
    const patterns = manifest.hosts.map(hostName);

    const iso = (ms) => new Date(ms).toISOString();
    /**
     * A blocked write of `entry`'s, by `method` and where it went (`where`:
     * `{path, query}`), `refused` when the runtime refused it: kept by
     * method, path (checked, withheld, cut), query and refusal, counted.
     */
    function wrote(entry, method, where, refused) {
      const path = where && typeof where.path === 'string' ? bare(where.path) : null;
      if (path === null) return;
      const shown = cut(withhold(path, held));
      const query = where.query === true;
      const key = `${method} ${shown} ${query} ${refused}`;
      const seen = entry.wrote.get(key);
      if (seen !== undefined) seen.count += 1;
      else if (entry.wrote.size < BLOCKED_WRITES) entry.wrote.set(key, { method, path: shown, query, count: 1, refused });
    }

    /**
     * Adds one request to `list`'s count for `host` (a read, a write, or of a
     * method not seen); a blocked write with where it went (`write`:
     * `{method, where, refused}`).
     */
    function count(list, host, kind, at, known, write) {
      let entry = list.get(host);
      if (entry === undefined) {
        if (list.size >= HOSTS) {
          past.add(`${list === contacted ? 'c' : list === blocked ? 'b' : 'n'} ${host}`);
          return;
        }
        entry = { host, reads: 0, writes: 0, unknown: 0, first: at, last: at, known: new Map(), wrote: new Map() };
        list.set(host, entry);
      }
      entry[kind] += 1;
      if (known) {
        const key = `${known.method} ${known.url}`;
        const seen = entry.known.get(key) || { method: known.method, url: known.url, note: known.note, count: 0 };
        seen.count += 1;
        entry.known.set(key, seen);
      }
      if (write && kind === 'writes') wrote(entry, write.method, write.where, write.refused);
      entry.first = Math.min(entry.first, at);
      entry.last = Math.max(entry.last, at);
      onChange();
    }
    const kindOf = (method) => (READS.includes(String(method).toUpperCase()) ? 'reads' : 'writes');

    const out = (entry, withUnknown) => {
      const kept = { host: entry.host, reads: entry.reads, writes: entry.writes, first: iso(entry.first), last: iso(entry.last) };
      if (withUnknown) {
        kept.unknown = entry.unknown;
        const note = knownNote(entry.host);
        if (note !== undefined) kept.note = note;
        if (entry.known && entry.known.size > 0) kept.known_writes = [...entry.known.values()].map((k) => ({ ...k }));
        if (entry.wrote && entry.wrote.size > 0) kept.blocked_writes = [...entry.wrote.values()].map((w) => ({ ...w }));
      } else if (certificates.has(entry.host)) kept.certificate = certificates.get(entry.host);
      return kept;
    };

    return {
      /** A request that reached `host` (its response started, or it was redirected). */
      contacted(host, method, at) {
        count(contacted, host, kindOf(method), at);
      },
      /**
       * A request to `host` the guard let through that failed at the
       * connection (refused, its name not resolved, an address it can't
       * use): the person's network stopped it, not the guard.
       */
      refusedByNetwork(host, method, at) {
        count(refusedNet, String(host).toLowerCase(), kindOf(method), at);
      },
      /**
       * The organisation (`O`) the certificate of `host` names, as Firefox
       * gives it to the guard (webRequest.getSecurityInfo); kept for a
       * contacted host only, the first one said.
       */
      certificate(host, organisation) {
        if (certificates.has(host) || certificates.size >= HOSTS) return;
        certificates.set(host, String(organisation));
        onChange();
      },
      /**
       * A request to `host` the guard blocked; `write` is the guard's verdict
       * (a write to a declared host), `known` the known page write it is
       * ({method, url, note}), if any; `where` where a write went ({path, query}).
       */
      blocked(host, method, at, write, known, where) {
        const verb = String(method).toUpperCase();
        count(blocked, host, write ? 'writes' : kindOf(method), at, write ? known : undefined, { method: verb, where, refused: false });
      },
      /**
       * What the page's own timing lists ([{host, at, last, count}], all of
       * it so far): hosts the guard blocked that webRequest couldn't see,
       * method not seen. Hosts the manifest allows, and those the guard
       * counted, are left out.
       */
      page(entries, own = []) {
        page = entries.filter((e) => !patterns.some((p) => covers(p, e.host)));
        files = own.filter((e) => !patterns.some((p) => covers(p, e.host)));
        onChange();
      },
      /** The registrable domains whose files the guard lets the page load (decision 29). */
      own(domains) {
        ownDomains = [...domains];
        onChange();
      },
      /**
       * A request of the adapter's own the runtime refused (a host its
       * manifest doesn't declare, a write it doesn't: it never left), as the
       * runtime tells it: blocked, by its method, a write with its path and
       * whether it had a query (`where`, the runtime's word, checked again,
       * a segment `heldBy` says holds a header the run captured withheld).
       * Answers whether it was counted (a host and method that read as such).
       */
      refused(host, method, at, where, heldBy = () => false) {
        const name = String(host).toLowerCase();
        const verb = String(method).toUpperCase();
        if (!HOST.test(name) || !METHOD.test(verb)) return false;
        const path = where && typeof where.path === 'string' ? withhold(String(where.path), heldBy) : undefined;
        count(blocked, name, kindOf(verb), at, undefined, { method: verb, where: path === undefined ? undefined : { path, query: where.query }, refused: true });
        return true;
      },
      /**
       * One of the adapter's own requests, answered or failed, as the
       * background brokered it (`{kind, method, host, path, status, size}`,
       * runner/runs.js, its path's segments the runtime withheld already
       * WITHHELD): checked again, and kept by method, host and path; a segment `held`
       * says holds a header the run captured withheld. Answers whether it
       * was kept (or counted past REQUESTS); one that doesn't read as a
       * request of the manifest's hosts is dropped.
       */
      requested(message, held = () => false) {
        if (!message || !['fetch', 'download', 'navigation'].includes(message.kind)) return false;
        const method = String(message.method).toUpperCase();
        const host = String(message.host).toLowerCase();
        if (!METHOD.test(method) || !HOST.test(host) || !patterns.some((p) => covers(p, host))) return false;
        const path = bare(message.path);
        if (path === null) return false;
        const status = Number.isInteger(message.status) && message.status >= 100 && message.status <= 599 ? message.status : null;
        const size = status !== null && Number.isSafeInteger(message.size) && message.size >= 0 ? message.size : null;
        // Withheld first, then cut: a short secret's segment grows into
        // WITHHELD, and a path cut before would grow past PATH (which Il
        // Conto refuses, the whole report with it).
        if (requests.length >= REQUESTS) requestsMore += 1;
        else requests.push({ kind: message.kind, method, host, path: cut(withhold(path, held)), status, size, at: iso(now()) });
        onChange();
        return true;
      },
      /** A line of the run's log: kept as written (cut past LOG_LINE), past LOGS counted only. */
      log(line) {
        if (logs.length >= LOGS) logsMore += 1;
        else logs.push(logLine(line));
        onChange();
      },
      /**
       * The run ended, with its `result` ({outcome, reason}) when it said
       * one; a refusal's reason keeps what the refusal said (`said`: the
       * runtime's words, which name a field and never hold a value it read,
       * "transactions[3].description holds a token the adapter read"), so a
       * failure can be read from the record without running it again. A
       * partial run keeps each account it didn't read (`accounts`): the
       * name the run read for it (of `named`, its accounts output), else
       * null, and what its site script said of it (a code, or its problem
       * and what to do, which the runtime let through), never the
       * account's id nor a value.
       */
      end(result = null, named = []) {
        ended = now();
        if (result && typeof result.outcome === 'string') {
          const reason = typeof result.reason === 'string' ? result.reason : null;
          const refusal = (Array.isArray(result.refusals) ? result.refusals : []).find((r) => r && r.code === reason && typeof r.message === 'string');
          const said = refusal === undefined ? '' : logLine(refusal.message);
          const missed = result.outcome === 'partial' && Array.isArray(result.accounts) ? result.accounts.filter((a) => a && typeof a === 'object') : [];
          const names = new Map((Array.isArray(named) ? named : []).filter((a) => a && typeof a.name === 'string' && a.name.trim() !== '').map((a) => [a.account_id, a.name.trim()]));
          const accounts = missed.map((a) => ({
            account: names.has(a.account_id) ? logLine(names.get(a.account_id)) : null,
            reason: typeof a.reason === 'string' && a.reason !== '' ? logLine(a.reason) : null,
          }));
          outcome = { outcome: result.outcome, reason, ...(refusal === undefined ? {} : { said }), ...(accounts.length === 0 ? {} : { accounts }) };
        }
      },
      /** The run's record, as kept: the adapter, its domains, the counts. */
      snapshot() {
        const fromPage = new Map();
        // The hosts past HOSTS, with the page's timing's counted too (once each).
        const over = new Set(past);
        for (const e of page) {
          if (blocked.has(e.host)) continue;
          if (!fromPage.has(e.host) && fromPage.size + blocked.size >= HOSTS) {
            over.add(`b ${e.host}`);
            continue;
          }
          const first = Date.parse(e.at);
          fromPage.set(e.host, { host: e.host, reads: 0, writes: 0, unknown: e.count, first, last: Date.parse(e.last) });
        }
        // The page's own files from hosts webRequest didn't see, as contacted reads.
        const fromFiles = [];
        for (const e of files) {
          // The page's timing lists a request the network refused too: not contacted.
          const reached = e.count - (refusedNet.has(e.host) ? refusedNet.get(e.host).reads : 0);
          if (contacted.has(e.host) || reached <= 0) continue;
          if (contacted.size + fromFiles.length >= HOSTS) {
            over.add(`c ${e.host}`);
            continue;
          }
          fromFiles.push({ host: e.host, reads: reached, writes: 0, first: Date.parse(e.at), last: Date.parse(e.last) });
        }
        return {
          adapter: { kind: about.kind, id: about.id, version: about.version, name: manifest.name },
          institutions: manifest.institutions.map((i) => ({ name: i.name, domain: i.domain })),
          own_domains: [...ownDomains],
          hosts: [...patterns],
          host_purposes: hostPurposes(manifest),
          third_parties: (manifest.third_parties || []).map(partyOf),
          started: iso(started),
          ended: ended === null ? null : iso(ended),
          live: ended === null,
          outcome,
          contacted: [...contacted.values(), ...fromFiles].map((e) => out(e, false)),
          blocked: [...blocked.values(), ...fromPage.values()].map((e) => out(e, true)),
          network_refused: [...refusedNet.values()].map((e) => out(e, false)),
          more: over.size,
          requests: requests.map((r) => ({ ...r })),
          requests_more: requestsMore,
          logs: [...logs],
          logs_more: logsMore,
        };
      },
    };
  }

  /**
   * How closely a manifest host `pattern` names `host` (a host, or a
   * manifest pattern itself, as Details asks): the same pattern most, then a
   * `*.` pattern covering it, the longer (narrower) first, then a `*.`
   * pattern's own domain; 0 when it doesn't.
   */
  function closeness(pattern, host) {
    if (pattern === host) return Infinity;
    if (pattern.startsWith('*.') && covers(pattern, host)) return pattern.length;
    return domainOf(pattern) === host ? 1 : 0;
  }

  /**
   * What the adapter's manifest says `host` is for: the purpose it gives the
   * host (decision 14, ADR-1009: a host `{host, purpose}`), the most
   * specific entry naming it first (`closeness`), whatever their order;
   * else its declared third party's (by its registrable domain), else null.
   * `host` may be a manifest pattern (`*.bank.example`): its own entry's.
   * A record kept before hosts had purposes has none.
   */
  function purposeOf(record, host) {
    const own = hostPurposeOf(record, host);
    if (own !== null) return own;
    const domain = domainOf(host);
    const party = record.third_parties.find((t) => under(domain, t.domain));
    return party === undefined ? null : party.purpose;
  }

  /** The purpose the manifest gives `host` itself (its most specific entry naming it), or null. */
  function hostPurposeOf(record, host) {
    let best = null;
    let bestScore = 0;
    for (const e of record.host_purposes || []) {
      const score = closeness(e.host, host);
      if (score > bestScore) [best, bestScore] = [e, score];
    }
    return best === null ? null : best.purpose;
  }

  /**
   * The registrable domain the manifest names that `host` is under (one of
   * its institutions', or a declared third party's), or null: the domain a
   * "Who owns it?" asks the registry about (runner/rdap.js).
   */
  function registrable(record, host) {
    const named = [...record.institutions, ...record.third_parties].find((d) => under(host, d.domain));
    return named === undefined ? null : named.domain;
  }

  /**
   * What `host` is, for the person: `{kind, text}`. `known(host)` answers
   * a known list's `{organisation, category}` or null; none is bundled
   * (null), and then a domain in none of the adapter's lists says so.
   * `allowed`: `host` is one of the manifest's hosts (a `*.` one's domain).
   */
  function classify(record, host, known = null, allowed = false) {
    const institution = record.institutions.find((i) => under(host, i.domain));
    const purpose = purposeOf(record, host);
    if (institution !== undefined) {
      return { kind: 'institution', text: purpose === null ? t()('activity_what_institution', { name: institution.name }) : t()('activity_what_institution_purpose', { name: institution.name, purpose }) };
    }
    if (purpose !== null) return { kind: 'purpose', text: t()('activity_what_purpose', { purpose, name: record.adapter.name }) };
    if (allowed || record.hosts.some((p) => covers(p, host))) return { kind: 'allowed', text: t()('activity_what_allowed_host', { name: record.adapter.name }) };
    if (known === null) return { kind: 'unlisted', text: t()(UNLISTED) };
    const found = known(host);
    if (found === null) return { kind: 'unknown', text: t()(UNKNOWN) };
    return { kind: 'known', text: t()('activity_what_known', found) };
  }

  /**
   * The registrable domain under which the guard let `host`, a host the
   * manifest doesn't declare, send the page's own files (decision 29): one
   * of the record's `own_domains` (none in a record kept before them), or null.
   */
  function ownFilesOf(record, host) {
    if (record.hosts.some((p) => covers(p, host))) return null;
    const found = (record.own_domains || []).find((d) => under(host, d));
    return found === undefined ? null : found;
  }

  /**
   * The declared third party (decision 31) the guard let `host`, a host the
   * manifest's hosts don't cover, send the page what it may: the record's
   * third party whose domain, as written, covers it (`*.x` its subdomains),
   * or null. A record kept before third parties said what they may has none.
   */
  function allowedPartyOf(record, host) {
    if (record.hosts.some((p) => covers(p, host))) return null;
    const found = record.third_parties.find((t) => Array.isArray(t.may) && covers(t.domain, host));
    return found === undefined ? null : found;
  }

  /**
   * A run's record grouped as the person reads it: contacted, not
   * contacted, blocked, each domain with its counts and what it is (a
   * blocked one with a known note, ADR-1011: its note, as written), and the
   * run's report, the shared pages' model of the same groups.
   */
  function view(record, known = null) {
    const what = (host) => classify(record, host, known);
    // Each row's domain to ask a registry about, and the registrable one the manifest names.
    const asked = (host) => ({ domain: host, hint: registrable(record, host) });
    const contactedWhat = (host) => {
      const own = ownFilesOf(record, host);
      if (own !== null) return { kind: 'own-files', text: OWN_FILES(own) };
      const party = allowedPartyOf(record, host);
      return party === null ? what(host) : { kind: 'third-party-allowed', text: ALLOWED(party.purpose) };
    };
    // A declared third party's blocked requests: what it may, the rest stays blocked.
    const blockedWhat = (host) => {
      const party = allowedPartyOf(record, host);
      return party === null ? what(host) : { kind: 'third-party-allowed', text: t()('activity_what_party_blocked', { allowed: ALLOWED(party.purpose), may: MAY_TEXT(party.may) }) };
    };
    const contacted = record.contacted.map((e) => ({ ...e, count: e.reads + e.writes, what: contactedWhat(e.host), ...asked(e.host) }));
    const notContacted = record.hosts
      .filter((p) => !record.contacted.some((e) => covers(p, e.host)))
      .map((p) => ({ host: p, what: classify(record, domainOf(p), known, true), ...asked(domainOf(p)) }));
    const blocked = record.blocked.map((e) => ({
      ...e,
      count: e.reads + e.writes + e.unknown,
      what: typeof e.note === 'string' ? { kind: 'known-blocked', text: e.note } : blockedWhat(e.host),
      ...asked(e.host),
    }));
    // Let through by the guard, refused by the person's network (none in a record kept before).
    const refusedByNetwork = (record.network_refused || []).map((e) => ({ ...e, count: e.reads + e.writes, what: contactedWhat(e.host), ...asked(e.host) }));
    return {
      id: record.adapter.id,
      name: record.adapter.name,
      version: record.adapter.version || null,
      live: record.live,
      started: record.started,
      ended: record.ended,
      outcome: record.outcome || null,
      contacted,
      notContacted,
      blocked,
      refusedByNetwork,
      more: record.more || 0,
      requests: (record.requests || []).map((r) => ({ ...r })),
      requestsMore: record.requests_more || 0,
      // The run's log (none in a record kept before it had one).
      logs: [...(record.logs || [])],
      logsMore: record.logs_more || 0,
      writeBlocked: blocked.some((e) => unknownWrites(e) > 0),
      // Il Conto's network report of the run, which the card's groups are drawn from (ADR-1041).
      report: report(record),
    };
  }

  /**
   * What `host` is, as Il Conto's network report says it (its
   * `domains::what`; a contacted host of the site's own files is its
   * `own_files`, `report`): a known blocked host's note, the purpose the
   * manifest gives the host, its institution's own site, a declared third
   * party's purpose, one of the manifest's hosts, or none of those.
   */
  function reportWhat(record, host, note) {
    if (typeof note === 'string') return { kind: 'known', note };
    const purpose = hostPurposeOf(record, host);
    if (purpose !== null) return { kind: 'host_purpose', purpose };
    const institution = record.institutions.find((i) => under(host, i.domain));
    if (institution !== undefined) return { kind: 'institution', name: institution.name };
    const party = record.third_parties.find((t) => under(host, t.domain));
    if (party !== undefined) return { kind: 'third_party', purpose: party.purpose };
    return record.hosts.some((p) => covers(p, host)) ? { kind: 'declared' } : { kind: 'other' };
  }

  /**
   * A run's record as Il Conto's network report (its `RunDomains`, ADR-1031),
   * the one the export sends with what the run read: the domains contacted,
   * not contacted and blocked, each with what it is, the manifest's hosts,
   * and the adapter's own requests. Nothing Il Conto's model hasn't (no
   * certificate, no times of the run). `ownFiles`: whether the Il Conto it
   * goes to knows `own_files` (its `network.own_files`); an older one
   * refuses the kind, and with it the report, so there the site's own files
   * say what `reportWhat` says (the institution's own site), as before.
   * `navigation`: whether it knows the request kind `navigation` (its
   * `network.navigation`, Il Conto's ADR-1228 amended 2026-12-01); an older
   * one refuses the kind, so there a page the adapter opened is the kind it
   * knows for a page the adapter read, `fetch`, with the same method, host,
   * path, status and size: still in the report.
   */
  function report(record, { ownFiles = true, navigation = true } = {}) {
    const host = (e, what = reportWhat(record, e.host, e.note)) => ({ host: e.host, what, reads: e.reads, writes: e.writes, unseen: e.unknown || 0, first: e.first, last: e.last });
    // A contacted host the guard let through as the site's own files (decision 29): Il Conto's `own_files`.
    const contacted = (e) => {
      const own = ownFiles ? ownFilesOf(record, e.host) : null;
      return own === null ? host(e) : host(e, { kind: 'own_files', domain: own });
    };
    const blocked = (e) => ({
      ...host(e),
      ...(e.known_writes && e.known_writes.length > 0 ? { known_writes: e.known_writes.map((k) => ({ method: k.method, url: k.url, note: k.note, count: k.count })) } : {}),
      ...(e.blocked_writes && e.blocked_writes.length > 0 ? { blocked_writes: e.blocked_writes.map((w) => ({ method: w.method, path: w.path, query: w.query, count: w.count, refused: w.refused })) } : {}),
    });
    const out = {
      contacted: record.contacted.map(contacted),
      not_contacted: record.hosts
        .filter((p) => !record.contacted.some((e) => covers(p, e.host)))
        .map((p) => ({ host: p, what: reportWhat(record, domainOf(p)) })),
      blocked: record.blocked.map(blocked),
      allowed: [...record.hosts],
    };
    if (record.more > 0) out.more = record.more;
    const requests = record.requests || [];
    if (requests.length > 0) out.requests = requests.map((r) => (navigation || r.kind !== 'navigation' ? { ...r } : { ...r, kind: 'fetch' }));
    if (record.requests_more > 0) out.requests_more = record.requests_more;
    return out;
  }

  /** A blocked domain's writes the manifest doesn't know the page sends. */
  function unknownWrites(e) {
    return e.writes - (e.known_writes || []).reduce((n, k) => n + k.count, 0);
  }

  /** The kept runs ({latest, runs, past}), as the background keeps them, or none yet. */
  const EMPTY = { latest: null, runs: {}, past: {} };
  /** How many earlier runs of an adapter are kept, as their summaries (the side panel's history of a source). */
  const PAST = 9;

  /**
   * Of a run's blocked domains, those its adapter expects (`usual`: a known
   * blocked host with its note, ADR-1011; a declared third party, decision
   * 31; a host whose every request was a page write the manifest knows; or
   * one blocked in an earlier run, `before`, the hosts of its past runs) and
   * the others (`unexpected`), in the record's order.
   */
  function blockedSplit(record, before = []) {
    const seen = new Set(before);
    const expected = (e) => typeof e.note === 'string'
      || allowedPartyOf(record, e.host) !== null
      || ((e.known_writes || []).length > 0 && e.reads === 0 && (e.unknown || 0) === 0 && unknownWrites(e) === 0)
      || seen.has(e.host);
    return { usual: record.blocked.filter(expected), unexpected: record.blocked.filter((e) => !expected(e)) };
  }

  /**
   * An ended run's summary, as an adapter's history keeps it: when it
   * started and ended, how it ended, how many domains it reached and the
   * hosts it blocked (at most HOSTS), those it didn't expect counted.
   */
  function pastOf(record, before = []) {
    const { unexpected } = blockedSplit(record, before);
    return {
      started: record.started,
      ended: record.ended,
      outcome: record.outcome ? { outcome: record.outcome.outcome || null, reason: record.outcome.reason || null } : null,
      contacted: record.contacted.length,
      blocked: record.blocked.map((e) => e.host).slice(0, HOSTS),
      unexpected: unexpected.length,
    };
  }

  /** The hosts an adapter's earlier runs blocked (`past`, its summaries). */
  const blockedBefore = (past) => [...new Set((past || []).flatMap((p) => p.blocked))];

  /**
   * `kept` with `record` as its adapter's last run, and the latest one; the
   * run it takes the place of, when another, summed up in its adapter's
   * past runs (the newest first, at most PAST).
   */
  function keep(kept, record) {
    const at = kept || EMPTY;
    const id = record.adapter.id;
    const was = at.runs[id];
    const past = { ...(at.past || {}) };
    if (was !== undefined && was.started !== record.started) {
      const earlier = past[id] || [];
      past[id] = [pastOf(was, blockedBefore(earlier)), ...earlier].slice(0, PAST);
    }
    return { latest: id, runs: { ...at.runs, [id]: record }, past };
  }

  /**
   * `kept` with `line` added to the log of adapter `id`'s last run when
   * that run is the one that started at `started` (what the export did
   * with it once it ended: what Il Conto kept of it); else `kept` as it
   * is, a later run's record untouched. Kept as the run's own lines are:
   * cut past LOG_LINE, past LOGS counted only.
   */
  function logAfter(kept, id, started, line) {
    const record = kept && kept.runs ? kept.runs[id] : undefined;
    if (record === undefined || record.started !== started) return kept;
    const logs = record.logs || [];
    const more = logs.length >= LOGS ? { logs_more: (record.logs_more || 0) + 1 } : { logs: [...logs, logLine(line)] };
    return { ...kept, runs: { ...kept.runs, [id]: { ...record, ...more } } };
  }

  /**
   * `kept` after a background that stopped mid-run started again: a run
   * still marked live ended then, its end unknown.
   */
  function settle(kept) {
    if (!kept) return null;
    const runs = {};
    let changed = false;
    for (const [id, record] of Object.entries(kept.runs)) {
      changed ||= record.live;
      runs[id] = record.live ? { ...record, live: false } : record;
    }
    return changed ? { ...kept, runs } : null;
  }

  // While the person browses a supported site (ADR-1021): each tab's
  // domains, kept apart from the runs' records.

  /**
   * Where the background keeps each tab's domains while it is on a
   * supported site: `storage.session`, so nothing outlives the browser's
   * session.
   */
  const BROWSING = 'ilconto.browsing';
  /** How often a tab's live domains are written while they change. */
  const BROWSING_MS = 500;
  /** How long the supported sites, once read, are used before they are read again. */
  const SITES_MS = 2000;
  const PROTOCOLS = /^(?:https?|wss?):$/;
  /** The most pages and hosts whose source a tab's record keeps. */
  const SOURCES = 4 * HOSTS;

  const uniqueBy = (items, key) => [...new Map(items.map((i) => [key(i), i])).values()];

  /**
   * A tab's record on `site` (runner/pause.js's `siteFor`: its label and
   * domains), a page of it on `page`, for the site's adapters' `manifests`:
   * their hosts (the list), institutions, purposes and third parties
   * together, and no domain yet; begun at `at` (ms).
   */
  function tabRecord(site, page, manifests, at) {
    const iso = new Date(at).toISOString();
    return {
      site: { label: site.label, domains: [...site.domains] },
      page,
      adapters: manifests.map((m) => ({ id: m.id, name: m.name, hosts: m.hosts.map(hostName) })),
      institutions: uniqueBy(manifests.flatMap((m) => m.institutions.map((i) => ({ name: i.name, domain: i.domain }))), (i) => i.domain),
      hosts: [...new Set(manifests.flatMap((m) => m.hosts.map(hostName)))],
      host_purposes: uniqueBy(manifests.flatMap(hostPurposes), (h) => h.host),
      third_parties: uniqueBy(manifests.flatMap((m) => (m.third_parties || []).map(partyOf)), (t) => t.domain),
      started: iso,
      updated: iso,
      seen: [],
      // Which source counts each host of each page ("<page> <host>": true
      // for webRequest, false for the page's timing), chosen once.
      sources: {},
      // The watcher found the page's timing full when it went in: hosts may be missing.
      full: false,
    };
  }

  /** Whether the list of the tab's site's adapters (their hosts) holds `host`. */
  const listed = (record, host) => record.hosts.some((p) => covers(p, host));

  /**
   * Counts `n` requests to `host` in a tab's `record` as `status`
   * ('allowed', 'outside' or 'blocked'), of `kind` ('reads', 'writes', or
   * 'unknown': method not seen), from `first` to `last` (ms). Answers
   * whether it was counted (a full list takes no new host).
   */
  function tally(record, host, status, kind, { first, last = first, n = 1 }) {
    let entry = record.seen.find((e) => e.host === host && e.status === status);
    const [from, to] = [new Date(first).toISOString(), new Date(last).toISOString()];
    if (entry === undefined) {
      if (record.seen.length >= HOSTS) return false;
      entry = { host, status, reads: 0, writes: 0, unknown: 0, first: from, last: to };
      record.seen.push(entry);
    }
    entry[kind] += n;
    if (from < entry.first) entry.first = from;
    if (to > entry.last) entry.last = to;
    if (to > record.updated) record.updated = to;
    return true;
  }

  /**
   * A tab's record grouped as the person reads it: allowed (in the list of
   * the site's adapters), outside the list (not blocked: outside a run the
   * list only explains), blocked (the guard's, during a run), each domain
   * with its counts and what it is, as a run's (`classify`; "One of
   * <adapter>'s domains" names the adapter that lists it).
   */
  function tabView(record, known = null) {
    const by = (host) => record.adapters.find((a) => a.hosts.some((p) => covers(p, host))) || record.adapters[0];
    const rows = (status) => record.seen.filter((e) => e.status === status).map((e) => ({
      host: e.host,
      reads: e.reads,
      writes: e.writes,
      unknown: e.unknown,
      count: e.reads + e.writes + e.unknown,
      first: e.first,
      last: e.last,
      what: classify({ ...record, adapter: { name: by(e.host).name } }, e.host, known),
      domain: e.host,
      hint: registrable(record, e.host),
    }));
    return {
      site: record.site.label,
      adapters: record.adapters.map((a) => ({ id: a.id, name: a.name })),
      started: record.started,
      updated: record.updated,
      allowed: rows('allowed'),
      outside: rows('outside'),
      blocked: rows('blocked'),
      full: record.full,
    };
  }

  /** A page's host, for a page or request URL the network carries (null for any other). */
  function hostOfUrl(url) {
    try {
      const parsed = new URL(url);
      return PROTOCOLS.test(parsed.protocol) ? parsed.hostname : null;
    } catch {
      return null;
    }
  }

  /** The page a request came from: its own host for a page, else its initiator's (Chrome's initiator, Firefox's document or origin), else `page`. */
  function pageOf(details, page) {
    if (details.type === 'main_frame') return hostOfUrl(details.url);
    return hostOfUrl(details.initiator || details.documentUrl || details.originUrl || '') || page;
  }

  /** What the watcher said (runner/watch.js), as kept: hosts, times and counts only, so many at most. */
  function pageEntries(entries) {
    if (!Array.isArray(entries)) return [];
    const ok = (e) => e !== null && typeof e === 'object' && typeof e.host === 'string' && /^[a-z0-9.-]{1,253}$/i.test(e.host)
      && Number.isFinite(e.first) && Number.isFinite(e.last) && e.last >= e.first && Number.isInteger(e.count) && e.count > 0;
    return entries.filter(ok).slice(0, HOSTS).map((e) => ({ host: e.host.toLowerCase(), first: e.first, last: e.last, count: e.count }));
  }

  /**
   * Each tab's domains while it is on a supported site (ADR-1021), over
   * `env`: `session` (storage.session), `ready` (a promise: the pause read),
   * `site(host)` (the supported site of a page on `host` and its adapters'
   * manifests, `{site, manifests}`, or null), `paused(host)`,
   * `guarded(details)` (the hosts of the running adapter when the guard
   * holds a request, `{tabId, initiator | documentUrl | originUrl}`, as its
   * own scope says; else null), `blockedErrors` (the guard's), `sees(page,
   * host)` (a promise: whether webRequest sees a request from `page` to
   * `host`, the extension may reach both), `inject(tabId)` (the watcher
   * into the tab's page), `now()` (ms), `setTimeout`. Nothing is blocked here, and
   * nothing but hosts, kinds of method, counts and times is kept. Every
   * change goes in order, one at a time; the tabs are written at most every
   * BROWSING_MS.
   */
  function createBrowsing(env) {
    let tabs = {};
    let timer = null;
    const kindOf = (method) => (READS.includes(String(method).toUpperCase()) ? 'reads' : 'writes');
    const ready = Promise.all([
      env.session.get(BROWSING).then((got) => {
        const kept = got[BROWSING];
        if (kept && kept.tabs) tabs = kept.tabs;
      }, () => {}),
      env.ready,
    ]).then(() => {});
    let chain = ready;
    const write = () => {
      timer = null;
      return env.session.set({ [BROWSING]: { tabs } }).catch(() => {});
    };
    const changed = () => {
      if (timer === null) timer = env.setTimeout(write, BROWSING_MS);
    };
    /** `fn` once every change before it is done; a failure is none of the next one's. */
    const serial = (fn) => {
      chain = chain.then(fn).catch(() => {});
      return chain;
    };
    const drop = (tabId) => {
      if (tabs[tabId] === undefined) return;
      delete tabs[tabId];
      changed();
    };
    /** The site's id: its domains (sorted, as the pause keeps them). */
    const idOf = (site) => site.domains.join(' ');

    /**
     * Tab `tabId` is on `url`: its record kept on the same site, begun on a
     * supported one, else none (a page of no site, a paused one). Answers
     * the record, or null.
     */
    async function enter(tabId, url) {
      const host = hostOfUrl(url);
      const found = host === null || env.paused(host) !== null ? null : await env.site(host);
      if (found === null) {
        drop(tabId);
        return null;
      }
      const was = tabs[tabId];
      if (was !== undefined && idOf(was.site) === idOf(found.site)) {
        was.page = host;
        return was;
      }
      tabs[tabId] = tabRecord(found.site, host, found.manifests, env.now());
      changed();
      return tabs[tabId];
    }

    /** Whether a tab's page on `host` is one of its record's site. */
    const ofSite = (record, host) => host !== null && record.site.domains.some((d) => covers(d, host));

    /**
     * Whether webRequest counts the requests from `page` to `host` in
     * `record` (else the page's timing does): asked once per page and host
     * and kept, so a host is never counted by both nor by one, then the
     * other (SOURCES pairs at most kept; past them, asked each time).
     */
    async function byRequest(record, page, host) {
      const key = `${page} ${host}`;
      if (Object.prototype.hasOwnProperty.call(record.sources, key)) return record.sources[key];
      const sees = await env.sees(page, host).then((yes) => yes === true, () => false);
      if (Object.keys(record.sources).length < SOURCES) {
        record.sources[key] = sees;
        changed();
      }
      return sees;
    }

    /** Whether `host` is in the list for a request the guard holds (`held`, its hosts) or not (null: the site's adapters'). */
    const inList = (record, held, host) => (held === null ? listed(record, host) : held.some((p) => covers(p, host)));

    const browsing = {
      ready,
      /**
       * A request of a tab reached its host (webRequest's onResponseStarted,
       * onBeforeRedirect; from the browser's cache too, as the page's timing
       * counts it): allowed when the list holds it (the running adapter's,
       * for a request the guard holds) and webRequest is its source.
       */
      reached(details) {
        return serial(async () => {
          const host = hostOfUrl(details.url);
          if (details.tabId < 0 || host === null) return;
          const record = details.type === 'main_frame' ? await enter(details.tabId, details.url) : tabs[details.tabId];
          if (!record || !inList(record, env.guarded(details), host) || !(await byRequest(record, pageOf(details, record.page), host))) return;
          if (tally(record, host, 'allowed', kindOf(details.method), { first: details.timeStamp })) changed();
        });
      },
      /**
       * A request of a tab failed (onErrorOccurred): blocked when it is one
       * the guard holds (its own scope: never a tab it leaves out) and
       * failed as the guard's refusals do, webRequest its source.
       */
      failed(details) {
        return serial(async () => {
          const host = hostOfUrl(details.url);
          const record = tabs[details.tabId];
          if (record === undefined || host === null || !env.blockedErrors.includes(details.error) || env.guarded(details) === null) return;
          if (!(await byRequest(record, pageOf(details, record.page), host))) return;
          if (tally(record, host, 'blocked', kindOf(details.method), { first: details.timeStamp })) changed();
        });
      },
      /**
       * What the page's timing listed since the watcher last said
       * (runner/watch.js), for the tab's top document at `url`, its hosts
       * webRequest doesn't count (in Chrome it sees a request only when the
       * extension may reach the page too): one in the list is allowed,
       * method not seen; one outside it is outside the list, or blocked
       * when the guard holds the page's requests. `full`: the page's timing
       * was full when the watcher went in.
       */
      page(tabId, url, entries, full = false) {
        return serial(async () => {
          const record = tabs[tabId] || await enter(tabId, url);
          const top = hostOfUrl(url);
          if (record === null || !ofSite(record, top)) return;
          const held = env.guarded({ tabId, initiator: url });
          let any = false;
          if (full === true && !record.full) {
            record.full = true;
            any = true;
          }
          for (const e of pageEntries(entries)) {
            let status = 'outside';
            if (inList(record, held, e.host)) status = 'allowed';
            else if (held !== null) status = 'blocked';
            if (status !== 'outside' && await byRequest(record, top, e.host)) continue;
            any = tally(record, e.host, status, 'unknown', { first: e.first, last: e.last, n: e.count }) || any;
          }
          if (any) changed();
        });
      },
      /** Tab `tabId` went to `url` (tabs.onUpdated): the same site keeps its record, leaving it clears it. */
      navigated: (tabId, url) => serial(() => enter(tabId, url)),
      /** Tab `tabId` loaded `url`: the watcher goes into a supported site's page. */
      loaded(tabId, url) {
        return serial(async () => {
          if ((await enter(tabId, url)) !== null) await env.inject(tabId).catch(() => {});
        });
      },
      /** Tab `tabId` closed. */
      closed: (tabId) => serial(async () => drop(tabId)),
      /** After a pause changed: a tab on a paused site keeps nothing. */
      prune: () => serial(async () => {
        for (const [tabId, record] of Object.entries(tabs)) if (env.paused(record.page) !== null) drop(tabId);
      }),
      /** The background started: the open tabs (`list`, tabs.query's) watched, closed ones' records gone. */
      start: (list) => serial(async () => {
        const open = new Set(list.map((t) => String(t.id)));
        for (const tabId of Object.keys(tabs)) if (!open.has(tabId)) drop(tabId);
      }).then(() => Promise.all(list.filter((t) => typeof t.url === 'string').map((t) => browsing.loaded(t.id, t.url)))),
      /** Tab `tabId`'s record, or null. */
      record: (tabId) => tabs[tabId] || null,
      /** Writes the tabs now (the next timed write is then nothing new). */
      flush: () => serial(write),
    };
    return browsing;
  }

  return {
    KEY, HOSTS, REQUESTS, LOGS, LOG_LINE, BLOCKED_WRITES, PATH, CUT, WITHHELD, READS, UNLISTED, UNKNOWN, BROWSING, BROWSING_MS, SITES_MS, SOURCES, under, covers, domainOf, hostName, hostPurposes,
    OWN_FILES, ALLOWED, MAY_TEXT, partyOf, allowedPartyOf, reportPath, withhold, createRecorder, ownFilesOf, purposeOf, hostPurposeOf, registrable, classify, unknownWrites, view, reportWhat, report, PAST, blockedSplit, pastOf, blockedBefore, keep, logAfter, settle, tabRecord, listed, tally, tabView, hostOfUrl, pageOf, pageEntries, createBrowsing,
  };
});
