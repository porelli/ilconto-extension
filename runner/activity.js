// Il Conto extension: the domains of a run, as the person sees them (ADR-1002,
// decision 14; the user's request of 2026-11-25).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// While a run goes on, every domain it reached and every one the guard
// refused is counted here: the host, whether each request was a read or a
// write (by its method, or the guard's verdict), how many, and the first and
// last time. Nothing else: no path, no query, no body, no header. The
// counts are the whole run's, never one script's: nothing tells the page's
// requests from the adapter's (ADR-1002), so nothing here says who sent
// what.
//
// A run's record groups as the person reads it:
// - Contacted: the allowed domains reached during the run, with their counts;
// - Not contacted: the adapter's allowed domains nothing reached;
// - Blocked: what the guard refused, with counts and whether any was a write.
// And says what each domain is: the institution's own site (under one of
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
// Nothing
// is looked up outside the browser unless the person asks who owns a
// domain (runner/rdap.js, decision 17). In Firefox, a contacted host's TLS
// certificate's organisation, as the guard saw it.
//
// The background keeps the last run of each adapter (`storage.local`, KEY);
// the toolbar popup, the side panel and the adapters page show them
// (runner/activity-ui.js).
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
  const READS = ['GET', 'HEAD', 'OPTIONS'];
  /** What a domain in none of the adapter's lists is, with no known list bundled. */
  const UNLISTED = "Not one of this adapter's domains; not in a known list";
  /** What a domain a known list doesn't hold is. */
  const UNKNOWN = 'Unknown';

  /** Whether `host` is `domain` or under it. */
  const under = (host, domain) => host === domain || host.endsWith(`.${domain}`);

  /** Whether a manifest host (`bank.example`, `*.bank.example`) covers `host`, as the guard holds it. */
  function covers(pattern, host) {
    return pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;
  }

  /** A manifest host as a domain (`*.bank.example` is `bank.example`'s). */
  const domainOf = (pattern) => (pattern.startsWith('*.') ? pattern.slice(2) : pattern);

  /** A manifest host's pattern: a string, or `{host, purpose}` (ADR-1009). */
  const hostName = (entry) => (typeof entry === 'string' ? entry : entry.host);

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
   * `knownNote` on the run's manifest, ADR-1011).
   */
  function createRecorder(manifest, about, { now, onChange = () => {}, knownNote = () => undefined }) {
    const started = now();
    const contacted = new Map();
    const blocked = new Map();
    // Firefox: the organisation each contacted host's certificate names (decision 17).
    const certificates = new Map();
    // The hosts the page's own timing lists, which the guard blocked out of webRequest's sight.
    let page = [];
    let ended = null;
    const patterns = manifest.hosts.map(hostName);

    const iso = (ms) => new Date(ms).toISOString();
    /** Adds one request to `list`'s count for `host` (a read, a write, or of a method not seen). */
    function count(list, host, kind, at, known) {
      let entry = list.get(host);
      if (entry === undefined) {
        if (list.size >= HOSTS) return;
        entry = { host, reads: 0, writes: 0, unknown: 0, first: at, last: at, known: new Map() };
        list.set(host, entry);
      }
      entry[kind] += 1;
      if (known) {
        const key = `${known.method} ${known.url}`;
        const seen = entry.known.get(key) || { method: known.method, url: known.url, note: known.note, count: 0 };
        seen.count += 1;
        entry.known.set(key, seen);
      }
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
      } else if (certificates.has(entry.host)) kept.certificate = certificates.get(entry.host);
      return kept;
    };

    return {
      /** A request that reached `host` (its response started, or it was redirected). */
      contacted(host, method, at) {
        count(contacted, host, kindOf(method), at);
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
       * ({method, url, note}), if any.
       */
      blocked(host, method, at, write, known) {
        count(blocked, host, write ? 'writes' : kindOf(method), at, write ? known : undefined);
      },
      /**
       * What the page's own timing lists ([{host, at, last, count}], all of
       * it so far): hosts the guard blocked that webRequest couldn't see,
       * method not seen. Hosts the manifest allows, and those the guard
       * counted, are left out.
       */
      page(entries) {
        page = entries.filter((e) => !patterns.some((p) => covers(p, e.host)));
        onChange();
      },
      /** The run ended. */
      end() {
        ended = now();
      },
      /** The run's record, as kept: the adapter, its domains, the counts. */
      snapshot() {
        const fromPage = new Map();
        for (const e of page) {
          if (blocked.has(e.host) || fromPage.size + blocked.size >= HOSTS) continue;
          const first = Date.parse(e.at);
          fromPage.set(e.host, { host: e.host, reads: 0, writes: 0, unknown: e.count, first, last: Date.parse(e.last) });
        }
        return {
          adapter: { kind: about.kind, id: about.id, version: about.version, name: manifest.name },
          institutions: manifest.institutions.map((i) => ({ name: i.name, domain: i.domain })),
          hosts: [...patterns],
          host_purposes: hostPurposes(manifest),
          third_parties: (manifest.third_parties || []).map((t) => ({ domain: t.domain, purpose: t.purpose })),
          started: iso(started),
          ended: ended === null ? null : iso(ended),
          live: ended === null,
          contacted: [...contacted.values()].map((e) => out(e, false)),
          blocked: [...blocked.values(), ...fromPage.values()].map((e) => out(e, true)),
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
    let best = null;
    let bestScore = 0;
    for (const e of record.host_purposes || []) {
      const score = closeness(e.host, host);
      if (score > bestScore) [best, bestScore] = [e, score];
    }
    if (best !== null) return best.purpose;
    const domain = domainOf(host);
    const party = record.third_parties.find((t) => under(domain, t.domain));
    return party === undefined ? null : party.purpose;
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
      return { kind: 'institution', text: purpose === null ? `${institution.name}'s own site` : `${institution.name}'s own site: ${purpose}` };
    }
    if (purpose !== null) return { kind: 'purpose', text: `${purpose} (from ${record.adapter.name}'s list of domains)` };
    if (allowed || record.hosts.some((p) => covers(p, host))) return { kind: 'allowed', text: `One of ${record.adapter.name}'s domains` };
    if (known === null) return { kind: 'unlisted', text: UNLISTED };
    const found = known(host);
    if (found === null) return { kind: 'unknown', text: UNKNOWN };
    return { kind: 'known', text: `${found.organisation}: ${found.category}` };
  }

  /**
   * A run's record grouped as the person reads it: contacted, not
   * contacted, blocked, each domain with its counts and what it is (a
   * blocked one with a known note, ADR-1011: its note, as written).
   */
  function view(record, known = null) {
    const what = (host) => classify(record, host, known);
    // Each row's domain to ask a registry about, and the registrable one the manifest names.
    const asked = (host) => ({ domain: host, hint: registrable(record, host) });
    const contacted = record.contacted.map((e) => ({ ...e, count: e.reads + e.writes, what: what(e.host), ...asked(e.host) }));
    const notContacted = record.hosts
      .filter((p) => !record.contacted.some((e) => covers(p, e.host)))
      .map((p) => ({ host: p, what: classify(record, domainOf(p), known, true), ...asked(domainOf(p)) }));
    const blocked = record.blocked.map((e) => ({
      ...e,
      count: e.reads + e.writes + e.unknown,
      what: typeof e.note === 'string' ? { kind: 'known-blocked', text: e.note } : what(e.host),
      ...asked(e.host),
    }));
    return {
      id: record.adapter.id,
      name: record.adapter.name,
      live: record.live,
      started: record.started,
      ended: record.ended,
      contacted,
      notContacted,
      blocked,
      writeBlocked: blocked.some((e) => unknownWrites(e) > 0),
    };
  }

  /** A blocked domain's writes the manifest doesn't know the page sends. */
  function unknownWrites(e) {
    return e.writes - (e.known_writes || []).reduce((n, k) => n + k.count, 0);
  }

  /** The kept runs ({latest, runs}), as the background keeps them, or none yet. */
  const EMPTY = { latest: null, runs: {} };

  /** `kept` with `record` as its adapter's last run, and the latest one. */
  function keep(kept, record) {
    const at = kept || EMPTY;
    return { latest: record.adapter.id, runs: { ...at.runs, [record.adapter.id]: record } };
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

  return { KEY, HOSTS, READS, UNLISTED, UNKNOWN, under, covers, domainOf, hostName, hostPurposes, createRecorder, purposeOf, registrable, classify, unknownWrites, view, keep, settle };
});
