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
// with the host (the runtime's `knownNote`), as it stays blocked. Nothing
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
// the page's own timing (runner/watch.js) see them: allowed (the site's
// adapters' hosts), outside the list (not blocked: outside a run the list
// only explains), or blocked (the guard's, during a run), each with its
// counts and first and last time. Kept per tab in `storage.session`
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
    function count(list, host, kind, at) {
      let entry = list.get(host);
      if (entry === undefined) {
        if (list.size >= HOSTS) return;
        entry = { host, reads: 0, writes: 0, unknown: 0, first: at, last: at };
        list.set(host, entry);
      }
      entry[kind] += 1;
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
      /** A request to `host` the guard blocked; `write` is the guard's verdict (a write to a declared host). */
      blocked(host, method, at, write) {
        count(blocked, host, write ? 'writes' : kindOf(method), at);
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
      writeBlocked: blocked.some((e) => e.writes > 0),
    };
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
      third_parties: uniqueBy(manifests.flatMap((m) => (m.third_parties || []).map((t) => ({ domain: t.domain, purpose: t.purpose }))), (t) => t.domain),
      started: iso,
      updated: iso,
      seen: [],
    };
  }

  /** Whether the list of the tab's site's adapters (their hosts) holds `host`. */
  const listed = (record, host) => record.hosts.some((p) => covers(p, host));

  /**
   * Counts `n` requests to `host` in a tab's `record` as `status`
   * ('allowed', 'outside' or 'blocked'), of `kind` ('reads', 'writes', or
   * 'unknown': method not seen), from `first` to `last` (ms). `request`:
   * webRequest saw it, so the page's timing doesn't count that host again.
   * Answers whether it was counted (a full list takes no new host).
   */
  function tally(record, host, status, kind, { first, last = first, n = 1, request = false }) {
    let entry = record.seen.find((e) => e.host === host && e.status === status);
    const [from, to] = [new Date(first).toISOString(), new Date(last).toISOString()];
    if (entry === undefined) {
      if (record.seen.length >= HOSTS) return false;
      entry = { host, status, reads: 0, writes: 0, unknown: 0, first: from, last: to, request: false };
      record.seen.push(entry);
    }
    entry[kind] += n;
    if (from < entry.first) entry.first = from;
    if (to > entry.last) entry.last = to;
    entry.request ||= request;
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
   * manifests, `{site, manifests}`, or null), `paused(host)`, `inRun(tabId)`
   * (the tab is a run's own, the guard holding it), `running()`,
   * `blockedErrors` (the guard's), `inject(tabId)` (the watcher into the
   * tab's page), `now()` (ms), `setTimeout`. Nothing is blocked here, and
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

    const browsing = {
      ready,
      /** A request of a tab reached its host (webRequest's onResponseStarted, onBeforeRedirect): counted when the list holds it. */
      reached(details) {
        return serial(async () => {
          const host = hostOfUrl(details.url);
          if (details.tabId < 0 || host === null || details.fromCache) return;
          const record = details.type === 'main_frame' ? await enter(details.tabId, details.url) : tabs[details.tabId];
          if (record && listed(record, host) && tally(record, host, 'allowed', kindOf(details.method), { first: details.timeStamp, request: true })) changed();
        });
      },
      /** A request of a tab failed (onErrorOccurred): blocked when the guard refused it, during a run. */
      failed(details) {
        return serial(async () => {
          const host = hostOfUrl(details.url);
          const record = tabs[details.tabId];
          if (record === undefined || host === null || !env.running() || !env.blockedErrors.includes(details.error)) return;
          if (tally(record, host, 'blocked', kindOf(details.method), { first: details.timeStamp, request: true })) changed();
        });
      },
      /**
       * What the page's timing listed since the watcher last said
       * (runner/watch.js), for the tab's top document at `url`: a host in
       * the list webRequest didn't see (in Chrome it sees a request only
       * when it may reach the page too) is allowed, method not seen; one
       * outside it is outside the list, or blocked in a run's own tab
       * (unless webRequest counted it blocked).
       */
      page(tabId, url, entries) {
        return serial(async () => {
          const record = tabs[tabId] || await enter(tabId, url);
          if (record === null || !ofSite(record, hostOfUrl(url))) return;
          const guarded = env.inRun(tabId);
          const seenBy = (host, status) => record.seen.some((s) => s.host === host && s.status === status && s.request);
          let any = false;
          for (const e of pageEntries(entries)) {
            let status = 'outside';
            if (listed(record, e.host)) status = 'allowed';
            else if (guarded) status = 'blocked';
            if (status !== 'outside' && seenBy(e.host, status)) continue;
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
    KEY, HOSTS, READS, UNLISTED, UNKNOWN, BROWSING, BROWSING_MS, SITES_MS, under, covers, domainOf, hostName, hostPurposes, createRecorder, purposeOf,
    registrable, classify, view, keep, settle, tabRecord, listed, tally, tabView, hostOfUrl, pageEntries, createBrowsing,
  };
});
