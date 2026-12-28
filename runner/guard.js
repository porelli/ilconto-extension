// Il Conto extension: the network guard under an adapter's run (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// While a run goes on, every request of the run, the page's own and the
// adapter's, is held to the adapter's manifest at the network layer (design,
// Decision 2), under the runtime's own checks in ctx.fetch. The whole run is
// guarded, never one script's requests: nothing tells the page's code from
// the adapter's (the user's requirement of 2026-11-24, ADR-1002).
//
// Two scopes get the same rules:
// - the run's tab (`tabIds`), a tab the runner owns and closes;
// - what the institution's pages start outside it (`initiatorDomains`, every
//   tab but those open before the run): their workers (no tab), and popups
//   and tabs opened from the run's tab.
// And nothing at all goes from the extension's own pages outside a tab (the
// realm the adapter runs in).
//
// The rules, in declarativeNetRequest session rules in both browsers (they
// block without host permissions, so a host the extension may not reach is
// blocked too):
//   1 block everything (every resource type, the top frame's included);
//   2 block any method but GET, HEAD and OPTIONS to a declared host (a write);
//   3 allow GET, HEAD and OPTIONS to each declared host (https), and POST to
//     each declared write's URL;
//   4 block a method override in the URL (`_method`) and a GraphQL mutation
//     or subscription in a `query` parameter, and remove method-override
//     headers from requests to the declared hosts.
// And, at 3, the page's own files (ADR-1002 decision 29, the user's decision
// of 2026-11-29, "Allow the bank's own domain by rule"): a GET over https of
// a script, a style sheet, an image or a font from any host under one of the
// institutions' registrable domains (the Public Suffix List's, `ownDomains`:
// `loblaws.ca` for `assets.loblaws.ca`, never a bare suffix such as `co.uk`)
// is allowed, as the site's single-page app loads its code from a host of
// its own the adapter never needs (Loblaw's assets.loblaws.ca); since
// decision 31 (2026-11-29) so are its GETs of resource type `other` and its
// GET fetches and XHRs (reads) there. A frame or a write to such a host is
// held as before, and so is every other domain's file.
// And, at 3, the third parties the site can't run without (decision 31, the
// user's decision of 2026-11-29, "why don't we simply allow these sites?"):
// each of the manifest's `third_parties` lets the page GET scripts over https
// from its host, exactly as written (`*.x` only over a registrable domain x,
// never a public suffix), and what else it says it may (`may`: `styles`, its
// style sheets; `fonts`, its fonts; `reads`, GET fetches and XHRs; decision
// 31, amended 2026-11-29); never a frame, a write or anything else.
// A write's `{name}` path segment (ADR-1009) stands for exactly one segment
// of RFC 3986's unreserved characters (never `.` or `..`): its rule is a
// regex, as the runtime's `findWrite` matches it (but for the length, which
// a DNR regex can't count within Chrome's 2 KB).
// Firefox also checks bodies and headers (webRequest, blocking: GraphQL
// mutations, a GraphQL-only write taking anything else, and a write narrowed
// to named calls, ADR-1009, taking any other: its Aura actions from the
// body, its server action from the `Next-Action` header), the runtime's
// checkRequest, for the hosts the extension may see. Chrome sees no bodies
// and no headers (Decision 2): there a narrowed write's page requests are
// held to its URL only, and only ctx.fetch holds the adapter's own to its
// calls.
//
// What the guard blocked, for the run's notice: host, method and time, never
// the query's values or the body (a blocked write the manifest knows the page sends,
// its `known_page_writes`, with that entry: its method, URL as written and
// note, ADR-1011's amendment of 2026-11-27), from webRequest (for the hosts the extension may
// see) and from the agent in the tab (runner/agent.js). A blocked write (a
// method but a read, or a read the guard judged one) also keeps the path it
// was blocked at and whether its URL had a query (ADR-1002 decision 27,
// 2026-11-29), and whether it was a request the background sent for the
// adapter (`blocked(isOwn)`: by its method and the URL it started as). And, for the run's
// domains (runner/activity.js), the hosts its requests reached, with their
// methods and times only, and in Firefox the organisation each one's TLS
// certificate names (webRequest.getSecurityInfo, from the response the
// browser already has: no request of its own; Chrome has no such API).
//
// A session rule outlives a crashed background, so the runner clears the
// guard's rule ids when it starts.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoGuard = api;
})(globalThis, () => {
  'use strict';

  /** The rule ids the guard uses: one block of RUN_IDS per run. */
  const FIRST_ID = 1_000_000;
  const RUN_IDS = 1_000;
  const READS = ['get', 'head', 'options'];
  const OVERRIDES = ['x-http-method', 'x-http-method-override', 'x-method-override'];
  /** What the browsers name a request they blocked for an extension. */
  const BLOCKED_ERRORS = ['net::ERR_BLOCKED_BY_CLIENT', 'NS_ERROR_ABORT'];
  /** Hosts no adapter may name: GitHub's API, the publishing page's alone (ADR-1182 decision 3). */
  const RESERVED_HOSTS = ['api.github.com'];
  /**
   * What the browsers name a request that failed at the connection, never
   * the guard's: refused, its name not resolved (a DNS blocker's answer),
   * an address it can't use (a blocker's `0.0.0.0`), or a proxy that
   * refused it. The person's network or computer stopped it, not the guard
   * (decision 31, amended 2026-11-29: the live run's
   * `net::ERR_CONNECTION_REFUSED`).
   */
  const NETWORK_ERRORS = [
    'net::ERR_CONNECTION_REFUSED', 'net::ERR_NAME_NOT_RESOLVED', 'net::ERR_NAME_RESOLUTION_FAILED', 'net::ERR_ADDRESS_INVALID',
    'net::ERR_ADDRESS_UNREACHABLE', 'net::ERR_TUNNEL_CONNECTION_FAILED', 'net::ERR_PROXY_CONNECTION_FAILED',
    'NS_ERROR_CONNECTION_REFUSED', 'NS_ERROR_UNKNOWN_HOST', 'NS_ERROR_PROXY_CONNECTION_REFUSED', 'NS_ERROR_UNKNOWN_PROXY_HOST', 'NS_ERROR_PROXY_FORBIDDEN',
  ];
  /** The most blocked requests a run keeps for its notice. */
  const RECORDS = 200;
  /**
   * How long the guard still listens after its run ended, for what it
   * blocked: the browser tells the extension a little after the page.
   */
  const SETTLE_MS = 250;
  /**
   * The resource types of the page's own files (decision 29): scripts, style
   * sheets, images (Firefox's `imageset` too, where the browser has it) and
   * fonts.
   */
  const FILE_TYPES = ['script', 'stylesheet', 'image', 'imageset', 'font'];
  /**
   * The resource types a GET to the institutions' own domains may have
   * (decision 29, and since decision 31 the page's reads, fetch and XHR, and
   * what the browser calls `other`).
   */
  const OWN_TYPES = [...FILE_TYPES, 'xmlhttprequest', 'other'];
  /** What a declared third party may let the page fetch (decision 31), and the default. */
  const MAY = ['scripts', 'styles', 'fonts', 'images', 'reads'];
  const MAY_DEFAULT = ['scripts'];
  /** The resource types each of a third party's grants lets through. */
  const MAY_TYPES = { scripts: ['script'], styles: ['stylesheet'], fonts: ['font'], images: ['image', 'imageset'], reads: ['xmlhttprequest'] };
  /** The resource types every browser has (the rest come from its own list). */
  const RESOURCE_TYPES = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other'];

  /**
   * Every resource type the browser knows, named: a rule naming none leaves
   * the top frame out in Chrome (a page could navigate its tab anywhere), and
   * Firefox has types of its own (beacon, speculative, ...).
   */
  function resourceTypes(api) {
    const known = api.declarativeNetRequest.ResourceType;
    return known ? Object.values(known) : RESOURCE_TYPES;
  }

  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  /** A manifest host's pattern (`{host, purpose}` or the string, ADR-1009). */
  const hostName = (entry) => (typeof entry === 'string' ? entry : entry.host);
  /** The manifest's host patterns, without their purposes. */
  const hostNames = (manifest) => manifest.hosts.map(hostName);
  /** A write's placeholder segment, as the manifest writes it (and the URL parser encodes it). */
  const PLACEHOLDER = /^(?:\{|%7B)[a-z][a-z0-9_]{0,31}(?:\}|%7D)$/;
  /**
   * What a placeholder stands for, as RE2 (no lookahead): one or more of
   * `A-Z a-z 0-9 . _ ~ -`, but `.` and `..`. Unbounded: Chrome refuses a
   * regex that compiles past 2 KB, which a counted 128 does; the runtime's
   * checks (ctx.fetch, Firefox's webRequest) hold a segment to 128.
   */
  const SEGMENT = '(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*|\\.[A-Za-z0-9_~-][A-Za-z0-9._~-]*|\\.\\.[A-Za-z0-9._~-]+)';
  /** A write's path as a regex, each placeholder one segment. */
  const pathPattern = (pathname) => pathname.split('/').map((s) => (PLACEHOLDER.test(s) ? SEGMENT : escape(s))).join('/');
  /** One character of a name, written or percent-encoded. */
  const letter = (c) => `(?:${escape(c)}|%${c.charCodeAt(0).toString(16)})`;
  const named = (name) => name.split('').map(letter).join('');

  /** A URL parameter `_method`, however it is encoded. */
  const OVERRIDE_PARAMETER = `[?&]${named('_method')}(?:[=&#]|$)`;
  /**
   * A `query` parameter naming a mutation or a subscription, or with a
   * letter percent-encoded (which no real query needs, and which would hide
   * the keyword from the pattern).
   */
  const QUERY_WRITE = `[?&]${named('query')}=[^&#]*(?:mutation|subscription|%(?:[46][1-9a-f]|[57][0-9a]))`;

  /** A manifest host (`bank.example`, `*.bank.example`) as RE2 for a URL's host. */
  function hostPattern(host) {
    return host.startsWith('*.') ? `[^/:?#@]+\\.${escape(host.slice(2))}` : escape(host);
  }

  /** The URLs a host's reads may go to. */
  function readFilter(host) {
    return `^https://${hostPattern(host)}(?::443)?/`;
  }

  /** Any URL of a host, for its writes. */
  function hostFilter(host) {
    return `^[a-z]+://${hostPattern(host)}(?::\\d+)?/`;
  }

  /**
   * The URLs one declared write may go to: its URL (a placeholder one
   * segment), any query. Kept small: Chrome refuses a regex compiling past
   * 2 KB, which a `.*` tail or an optional port takes a long path past (the
   * browsers drop the default port from the URLs they match).
   */
  function writeFilter(url) {
    const parsed = new URL(url);
    return `^https://${escape(parsed.hostname)}${pathPattern(parsed.pathname)}(?:[?#]|$)`;
  }

  /** Whether a write's URL holds a placeholder. */
  const placeholders = (url) => new URL(url).pathname.split('/').some((s) => PLACEHOLDER.test(s));

  /**
   * The same as DNR url filters, matched as written: the URL alone (`|` at
   * both ends), and with a query. A regex of a long path (ING's) compiles
   * past the 2 KB DNR allows one; a filter has no such limit. A path with a
   * filter's own characters (`*`, `^`, `|`), or a placeholder, keeps the
   * regex.
   */
  function writeConditions(url) {
    const parsed = new URL(url);
    if (/[*^|]/.test(parsed.pathname) || placeholders(url)) return [{ regexFilter: writeFilter(url), isUrlFilterCaseSensitive: true }];
    const base = `|https://${parsed.hostname}${parsed.pathname}`;
    return [{ urlFilter: `${base}|`, isUrlFilterCaseSensitive: true }, { urlFilter: `${base}?`, isUrlFilterCaseSensitive: true }];
  }

  /** The domains whose pages start the requests of a run: the manifest's hosts. */
  function domains(manifest) {
    return [...new Set(hostNames(manifest).map((h) => (h.startsWith('*.') ? h.slice(2) : h)))];
  }

  /** Whether `host` is `domain` or under it. */
  const under = (host, domain) => host === domain || host.endsWith(`.${domain}`);

  /**
   * The registrable domains of the manifest's institutions, by
   * `registrable(host)` (the Public Suffix List's: null for a public suffix
   * itself), whose hosts' files the page may load (decision 29): none for an
   * institution whose domain is a bare suffix.
   */
  function ownDomains(manifest, registrable) {
    const found = (manifest.institutions || []).map((i) => registrable(String(i.domain).toLowerCase()));
    return [...new Set(found.filter((d) => typeof d === 'string' && d !== ''))];
  }

  /** The page's own files' rule (`{domains, types}`), with the browser's resource types `resource`. */
  const filesOf = (domains, resource) => ({ domains, types: OWN_TYPES.filter((t) => resource.includes(t)) });

  /** A GET over https (webRequest's details), its URL parsed, or null. */
  function httpsGet(details) {
    if (String(details.method).toUpperCase() !== 'GET') return null;
    try {
      const url = new URL(details.url);
      return url.protocol === 'https:' ? url : null;
    } catch {
      return null;
    }
  }

  /**
   * Whether a request (webRequest's details) is one the page may send to
   * its own domains (decisions 29 and 31): a GET over https of a file, a
   * read (fetch, XHR) or an `other` from a host whose registrable domain
   * (`registrable`) is one of `domains`.
   */
  function ownFile(domains, registrable, details) {
    if (domains.length === 0 || !OWN_TYPES.includes(details.type)) return false;
    const url = httpsGet(details);
    return url !== null && domains.includes(registrable(url.hostname));
  }

  /** Whether a third party's host pattern (`cdn.x.example`, `*.x.example`) covers `host`, as written. */
  function partyCovers(pattern, host) {
    const name = String(host).toLowerCase().replace(/\.$/, '');
    return pattern.startsWith('*.') ? name.endsWith(pattern.slice(1)) : name === pattern;
  }

  /**
   * The manifest's third parties (decision 31), each `{host, purpose, may}`:
   * its host as written (the entry's `domain`), and what the page may fetch
   * from it, `scripts` unless it says.
   */
  function thirdParties(manifest) {
    return (manifest.third_parties || []).map((t) => ({ host: t.domain, purpose: t.purpose, may: Array.isArray(t.may) ? [...t.may] : [...MAY_DEFAULT] }));
  }

  /** The resource types a third party lets through (decision 31), of the browser's own `resource`. */
  const partyTypes = (party, resource) => [...new Set(party.may.flatMap((m) => MAY_TYPES[m] || []))].filter((t) => resource.includes(t));

  /**
   * The declared third party a request (webRequest's details) may go to
   * (decision 31): a GET over https, to a host one covers, of a type it
   * lets through; else undefined.
   */
  function partyRequest(parties, details) {
    const url = httpsGet(details);
    if (url === null || url.port !== '') return undefined;
    return parties.find((p) => partyCovers(p.host, url.hostname) && p.may.some((m) => (MAY_TYPES[m] || []).includes(details.type)));
  }

  /**
   * What is wrong with the manifest's third parties (decision 31), as the
   * runtime's problems (`[{at, what}]`): what one may do is one or more of
   * `scripts`, `styles`, `fonts`, `images` and `reads`, each once; its host
   * is a host, never a public suffix, and a wildcard `*.x` only over a
   * registrable domain x (`registrable`, the Public Suffix List's); and it isn't one of the known blocked hosts,
   * which stay blocked. Neither a host nor a third party may be GitHub's API
   * (RESERVED_HOSTS), which only the publishing page reaches: the adding,
   * the catalogue and each run's start check it here.
   */
  function thirdPartyProblems(manifest, registrable) {
    const problems = [];
    // The hosts only the publishing page reaches, never a run (ADR-1182 decision 3).
    const reserved = (pattern) => RESERVED_HOSTS.some((h) => pattern === h || (pattern.startsWith('*.') && h.endsWith(pattern.slice(1))));
    (manifest.hosts || []).forEach((h, i) => {
      const host = String(typeof h === 'string' ? h : h.host).toLowerCase();
      if (reserved(host)) problems.push({ at: `hosts[${i}]`, what: `\`${host}\` is reached only by the publishing page, never by an adapter` });
    });
    (manifest.third_parties || []).forEach((t, i) => {
      if (reserved(String(t.domain).toLowerCase())) problems.push({ at: `third_parties[${i}].domain`, what: `\`${t.domain}\` is reached only by the publishing page, never by an adapter` });
    });
    (manifest.third_parties || []).forEach((t, i) => {
      const at = `third_parties[${i}]`;
      if (t.may !== undefined) {
        const ok = Array.isArray(t.may) && t.may.length > 0 && t.may.every((m) => MAY.includes(m)) && new Set(t.may).size === t.may.length;
        if (!ok) problems.push({ at: `${at}.may`, what: 'must be one or more of "scripts", "styles", "fonts", "images" and "reads", each once' });
      }
      const host = String(t.domain).toLowerCase();
      if (host.startsWith('*.')) {
        if (registrable(host.slice(2)) !== host.slice(2)) problems.push({ at: `${at}.domain`, what: `\`${t.domain}\`: a wildcard only over a registrable domain (\`*.example.com\`), never a public suffix or a host under one` });
      } else if (typeof registrable(host) !== 'string' || registrable(host) === '') {
        problems.push({ at: `${at}.domain`, what: `\`${t.domain}\` is a public suffix, not a host` });
      }
      if ((manifest.known_blocked || []).some((k) => partyCovers(k.host, host.replace(/^\*\./, '')) || partyCovers(host, k.host.replace(/^\*\./, '')))) {
        problems.push({ at: `${at}.domain`, what: `\`${t.domain}\` overlaps known_blocked: a known blocked host stays blocked` });
      }
    });
    return problems;
  }

  /** The words a refusal of the manifest's third parties says. */
  const problemsText = (problems) => problems.map((p) => `${p.at}: ${p.what}`).join('; ');

  /** The third parties that let something through in a browser with the resource types `resource`. */
  const partiesOf = (manifest, resource) => thirdParties(manifest).filter((p) => partyTypes(p, resource).length > 0);

  /**
   * The domains whose method-override headers are removed: the manifest's
   * hosts', and its third parties' that let the page read (decision 31).
   */
  const headerDomains = (manifest) => [...new Set([
    ...domains(manifest),
    ...thirdParties(manifest).filter((p) => p.may.includes('reads')).map((p) => (p.host.startsWith('*.') ? p.host.slice(2) : p.host)),
  ])];

  /**
   * The rules for one scope (`{tabIds}` or `{initiatorDomains,
   * excludedTabIds}`) of a run of `manifest`; `next()` numbers them.
   * `files` (`filesOf`) are the page's own files (decision 29), and each
   * third party's GETs of what it may (decision 31) are let through.
   */
  function scopeRules(manifest, scope, next, resource, files = filesOf([], resource)) {
    const types = { resourceTypes: resource };
    const rule = (priority, action, condition) => ({ id: next(), priority, action, condition: { ...scope, ...types, ...condition } });
    const list = [rule(1, { type: 'block' }, {})];
    for (const host of hostNames(manifest)) {
      list.push(rule(2, { type: 'block' }, { regexFilter: hostFilter(host), excludedRequestMethods: READS }));
      list.push(rule(3, { type: 'allow' }, { regexFilter: readFilter(host), requestMethods: READS }));
    }
    for (const write of manifest.writes || []) {
      for (const condition of writeConditions(write.url)) list.push(rule(3, { type: 'allow' }, { ...condition, requestMethods: ['post'] }));
    }
    if (files.domains.length > 0 && files.types.length > 0) {
      list.push(rule(3, { type: 'allow' }, { urlFilter: '|https://', requestDomains: files.domains, requestMethods: ['get'], resourceTypes: files.types }));
    }
    for (const party of partiesOf(manifest, resource)) {
      list.push(rule(3, { type: 'allow' }, { regexFilter: readFilter(party.host), requestMethods: ['get'], resourceTypes: partyTypes(party, resource) }));
    }
    list.push(rule(4, { type: 'block' }, { regexFilter: OVERRIDE_PARAMETER, isUrlFilterCaseSensitive: false }));
    list.push(rule(4, { type: 'block' }, { regexFilter: QUERY_WRITE, isUrlFilterCaseSensitive: false }));
    list.push(rule(4, {
      type: 'modifyHeaders',
      requestHeaders: OVERRIDES.map((header) => ({ header, operation: 'remove' })),
    }, { requestDomains: headerDomains(manifest) }));
    return list;
  }

  /** How many rules one scope takes (one more with the page's own files, one a third party). */
  const perScope = (manifest, files, resource) => 4 + 2 * manifest.hosts.length
    + (manifest.writes || []).reduce((n, write) => n + writeConditions(write.url).length, 0)
    + (files.domains.length > 0 && files.types.length > 0 ? 1 : 0)
    + partiesOf(manifest, resource).length;

  /**
   * The rules a run starts with, numbered from `first`: what the
   * institution's pages start outside the tabs in `excludedTabIds`, and
   * nothing from the extension's own pages outside a tab (`extension` is its
   * host: its id, or Firefox's internal UUID). `files` as scopeRules takes them.
   */
  function rules(manifest, excludedTabIds, first, extension, resource, files = filesOf([], resource)) {
    if (2 * perScope(manifest, files, resource) + 1 > RUN_IDS) throw new Error(`a manifest with more hosts and writes than a run's ${RUN_IDS} rules hold`);
    let id = first;
    const next = () => {
      id += 1;
      return id - 1;
    };
    const scope = { initiatorDomains: domains(manifest) };
    if (excludedTabIds.length > 0) scope.excludedTabIds = excludedTabIds;
    return [
      { id: next(), priority: 1, action: { type: 'block' }, condition: { tabIds: [-1], initiatorDomains: [extension], resourceTypes: resource } },
      ...scopeRules(manifest, scope, next, resource, files),
    ];
  }

  /** The rules for the run's tab, numbered after the run's first ones. */
  function tabRules(manifest, tabId, first, resource, files = filesOf([], resource)) {
    let id = first + 1 + perScope(manifest, files, resource);
    return scopeRules(manifest, { tabIds: [tabId] }, () => {
      id += 1;
      return id - 1;
    }, resource, files);
  }

  /** A webRequest body as the text the runtime checks (raw bytes, or a form). */
  function bodyText(requestBody) {
    if (!requestBody) return undefined;
    if (requestBody.raw) {
      const decoder = new TextDecoder();
      return requestBody.raw.map((part) => (part.bytes ? decoder.decode(part.bytes, { stream: true }) : '')).join('') + decoder.decode();
    }
    if (requestBody.formData) {
      const form = new URLSearchParams();
      for (const [name, values] of Object.entries(requestBody.formData)) for (const value of values) form.append(name, value);
      return form.toString();
    }
    return undefined;
  }

  /**
   * Firefox's verdict on one request of the run (webRequest's
   * onBeforeRequest details, `headers` with lower-case names): `{cancel:
   * true}` when the runtime's checks refuse it. `body` is the body's text
   * (the request's own by default).
   */
  function verdict(runtime, checks, details, headers = {}, body = bodyText(details.requestBody)) {
    const method = details.method.toUpperCase();
    const read = READS.includes(method.toLowerCase());
    try {
      runtime.checkRequest(checks, method, details.url, headers, read ? undefined : body ?? '');
      return {};
    } catch {
      return { cancel: true };
    }
  }

  /** `checks` with no write narrowed to its calls: all onBeforeRequest can judge without the headers. */
  const uncalled = (checks) => ({ ...checks, writes: checks.writes.map((w) => ({ ...w, calls: undefined })) });

  /**
   * Whether a POST to `url` is to a write narrowed to named calls (ADR-1009),
   * judged once the headers are known (a server action is named in one).
   */
  function narrowed(runtime, checks, method, url) {
    if (method.toUpperCase() !== 'POST') return false;
    try {
      return runtime.findWrites(checks.writes, new URL(url)).some((w) => w.calls !== undefined);
    } catch {
      return false;
    }
  }

  /** webRequest's request headers, with lower-case names (the last of a name). */
  const headerMap = (details) => Object.fromEntries((details.requestHeaders || []).map((h) => [h.name.toLowerCase(), h.value ?? '']));

  /** The request's headers name a method override: never a read. */
  function overrides(details) {
    const found = (details.requestHeaders || []).some((h) => OVERRIDES.includes(h.name.toLowerCase()));
    return found ? { cancel: true } : {};
  }

  /** The host a request came from (Chrome's initiator, Firefox's document or origin), or null. */
  function initiatorHost(details) {
    const from = details.initiator || details.documentUrl || details.originUrl;
    try {
      return new URL(from).hostname;
    } catch {
      return null;
    }
  }

  /**
   * The organisation (`O=`) a certificate's subject names (Firefox's
   * RFC 4514 form, `CN=www.bank.example,O=Example Bank plc,C=GB`; a value
   * may be quoted or escape its commas), or null.
   */
  function subjectOrganisation(subject) {
    if (typeof subject !== 'string') return null;
    const parts = [];
    let part = '';
    let quoted = false;
    for (let i = 0; i < subject.length; i += 1) {
      const c = subject[i];
      if (c === '\\' && i + 1 < subject.length) {
        part += subject[i + 1];
        i += 1;
      } else if (c === '"') quoted = !quoted;
      else if ((c === ',' || c === '+') && !quoted) {
        parts.push(part);
        part = '';
      } else part += c;
    }
    parts.push(part);
    const found = parts.map((p) => p.trim()).find((p) => /^O\s*=/i.test(p));
    const value = found === undefined ? '' : found.replace(/^O\s*=\s*/i, '').trim();
    return value === '' ? null : value;
  }

  /**
   * What Firefox's security info of a response says the server's
   * certificate is issued to (its organisation), for a connection it
   * trusts ('secure', or 'weak'), else null.
   */
  function certificateOrganisation(info) {
    if (!info || !['secure', 'weak'].includes(info.state) || !Array.isArray(info.certificates) || info.certificates.length === 0) return null;
    return subjectOrganisation(info.certificates[0].subject);
  }

  /** `url` without its fragment, as requests are compared. */
  function bare(url) {
    try {
      const parsed = new URL(url);
      parsed.hash = '';
      return parsed.href;
    } catch {
      return String(url);
    }
  }

  /** Where a blocked write was sent: its path, and whether its URL had a query (never the query). */
  function whereOf(url) {
    const parsed = new URL(url);
    return { path: parsed.pathname, query: parsed.search !== '' };
  }

  /**
   * Whether a blocked request was a write: anything but a read to a
   * declared host (one of the hosts, or a third party's, decision 31), or a
   * read carrying a method override or a mutation.
   */
  function isWrite(runtime, manifest, method, url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (!runtime.hostAllowed([...manifest.hosts, ...thirdParties(manifest).map((p) => p.host)], parsed.hostname)) return false;
    if (!READS.includes(method.toLowerCase())) return true;
    return new RegExp(OVERRIDE_PARAMETER, 'i').test(url) || new RegExp(QUERY_WRITE, 'i').test(url);
  }

  /**
   * Puts the guard on for a run of `manifest`, before its tab exists: what
   * the institution's pages start in any tab but `excludedTabIds` (the
   * person's) is held to the manifest at once. Answers the guard:
   * `addTab(tabId)` adds the run's tab, `blocked()` what it blocked (and
   * `blockedFor(tabId, since, method, url)`), `covered(details)` whether it holds a
   * request (its tab, or one the institution's pages start in a tab not
   * left out), `hosts` the manifest's hosts it allows (patterns),
   * `ownDomains` the registrable domains whose files the page may load
   * (decision 29), `ownHost(host)` whether `host` is under one,
   * `thirdParties` the declared third parties (`{host, purpose, may}`,
   * decision 31), `party(host)` the one covering `host`, and `split(page)`
   * the page's timing split by what it let through,
   * `remove()` takes it all off.
   * `env` is { api, runtime, firefox, extension, first, sleep(ms), record,
   * registrable }: `record` (runner/activity.js's recorder, optional) counts
   * each request of the run that reached a host and each one blocked;
   * `registrable(host)` answers a host's registrable domain (the Public
   * Suffix List's, null for a suffix), without which no file is let through.
   */
  async function install(env, manifest, excludedTabIds) {
    const { api, runtime, firefox, extension, first, record, registrable = () => null } = env;
    const own = ownDomains(manifest, registrable);
    const ownHost = (host) => own.includes(registrable(String(host).toLowerCase()));
    const resource = resourceTypes(api);
    // The third parties the site can't run without, as the browser can let them through (decision 31).
    const parties = partiesOf(manifest, resource);
    const party = (host) => parties.find((p) => partyCovers(p.host, host));
    const excluded = new Set(excludedTabIds);
    const tabs = new Set();
    const wanted = domains(manifest);
    const records = [];
    const seen = new Set();
    // Firefox: requests cancelled once their headers were known (a method
    // override, a call a narrowed write doesn't name), writes whatever their method.
    const overridden = new Set();
    // Each redirected request's first URL, so a blocked hop is its request's.
    const started = new Map();
    // The hosts the run's tab was sent to and the guard kept it from (its top frame), first first.
    const away = [];
    let ids = [];

    const covered = (details) => {
      if (tabs.has(details.tabId)) return true;
      if (excluded.has(details.tabId)) return false;
      const from = initiatorHost(details);
      return from !== null && wanted.some((d) => under(from, d));
    };
    const onError = (details) => {
      if (NETWORK_ERRORS.includes(details.error)) {
        // Let through by the guard, stopped by the person's network: said as such, never as blocked.
        if (record && covered(details) && !seen.has(details.requestId)) {
          seen.add(details.requestId);
          record.refusedByNetwork(new URL(details.url).hostname, details.method, details.timeStamp);
        }
        return;
      }
      if (!BLOCKED_ERRORS.includes(details.error) || !covered(details) || seen.has(details.requestId)) return;
      seen.add(details.requestId);
      const host = new URL(details.url).hostname;
      if (details.type === 'main_frame' && tabs.has(details.tabId) && !away.includes(host)) away.push(host);
      const method = details.method.toUpperCase();
      const write = overridden.has(details.requestId) || isWrite(runtime, manifest, method, details.url);
      const found = write ? runtime.knownPageWrite(manifest, method, details.url) : undefined;
      const known = found === undefined ? undefined : { method: found.method, url: found.url, note: found.note };
      // A write's path where it was blocked (a redirect's hop), and whether it had a query: never the query itself.
      const where = write || !READS.includes(method.toLowerCase()) ? whereOf(details.url) : undefined;
      if (record) record.blocked(host, method, details.timeStamp, write, known, where);
      if (records.length >= RECORDS) return;
      const url = started.get(details.requestId) || details.url;
      records.push({ host, method, at: new Date(details.timeStamp).toISOString(), tabId: details.tabId, write, known, where, url: bare(url) });
    };
    const onRedirect = (details) => {
      if (!started.has(details.requestId)) started.set(details.requestId, details.url);
    };
    // Each host a request of the run reached, once per request (a redirect's
    // hops each), never from the browser's cache nor the extension's own
    // files (the page bridge the page loads).
    const reached = new Set();
    const onReached = (details) => {
      const url = new URL(details.url);
      if (details.fromCache || !/^(?:https?|wss?):$/.test(url.protocol) || !covered(details)) return;
      const host = url.hostname;
      const key = `${details.requestId} ${host}`;
      if (reached.has(key)) return;
      reached.add(key);
      record.contacted(host, details.method, details.timeStamp);
    };

    const files = filesOf(own, resource);
    const added = rules(manifest, excludedTabIds, first, extension, resource, files);
    ids = added.map((r) => r.id);
    await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids, addRules: added });
    const listeners = [[api.webRequest.onErrorOccurred, onError], [api.webRequest.onBeforeRedirect, onRedirect]];
    api.webRequest.onErrorOccurred.addListener(onError, { urls: ['<all_urls>'] });
    api.webRequest.onBeforeRedirect.addListener(onRedirect, { urls: ['<all_urls>'] });
    if (record) {
      for (const event of [api.webRequest.onResponseStarted, api.webRequest.onBeforeRedirect]) {
        event.addListener(onReached, { urls: ['<all_urls>'] });
        listeners.push([event, onReached]);
      }
    }
    if (firefox) {
      const checks = { hosts: manifest.hosts, writes: runtime.writeRules(manifest) };
      const partial = uncalled(checks);
      // The bodies of POSTs to narrowed writes, until their headers are known.
      const bodies = new Map();
      const onRequest = (details) => {
        // The page's own files and reads (decisions 29 and 31), and what a third party may
        // send it (decision 31), as the DNR rules let them through.
        if (!covered(details) || ownFile(own, registrable, details) || partyRequest(parties, details) !== undefined) return {};
        if (!narrowed(runtime, checks, details.method, details.url)) return verdict(runtime, checks, details);
        const said = verdict(runtime, partial, details);
        if (!said.cancel) bodies.set(details.requestId, bodyText(details.requestBody) ?? '');
        return said;
      };
      const onHeaders = (details) => {
        if (!covered(details)) return {};
        let said = overrides(details);
        if (!said.cancel && bodies.has(details.requestId)) {
          said = verdict(runtime, checks, details, headerMap(details), bodies.get(details.requestId));
        }
        bodies.delete(details.requestId);
        if (said.cancel) overridden.add(details.requestId);
        return said;
      };
      api.webRequest.onBeforeRequest.addListener(onRequest, { urls: ['<all_urls>'] }, ['blocking', 'requestBody']);
      api.webRequest.onBeforeSendHeaders.addListener(onHeaders, { urls: ['<all_urls>'] }, ['blocking', 'requestHeaders']);
      listeners.push([api.webRequest.onBeforeRequest, onRequest], [api.webRequest.onBeforeSendHeaders, onHeaders]);
      if (record && api.webRequest.getSecurityInfo) {
        // The certificate of each https host the run reached, once a host:
        // getSecurityInfo answers only in a blocking onHeadersReceived.
        const asked = new Set();
        const onSecurity = (details) => {
          const url = new URL(details.url);
          if (url.protocol !== 'https:' || details.fromCache || !covered(details) || asked.has(url.hostname)) return undefined;
          asked.add(url.hostname);
          return api.webRequest.getSecurityInfo(details.requestId, {}).then((info) => {
            const organisation = certificateOrganisation(info);
            if (organisation !== null) record.certificate(url.hostname, organisation);
            return {};
          }, () => ({}));
        };
        api.webRequest.onHeadersReceived.addListener(onSecurity, { urls: ['<all_urls>'] }, ['blocking']);
        listeners.push([api.webRequest.onHeadersReceived, onSecurity]);
      }
    }
    function blockedHost(tabId, since, method, url) {
      const found = records.find((r) => r.tabId === tabId && Date.parse(r.at) >= since
        && r.method === String(method).toUpperCase() && r.url === bare(url));
      return found === undefined ? null : found.host;
    }
    return {
      covered,
      hosts: hostNames(manifest),
      ownDomains: [...own],
      ownHost,
      thirdParties: parties.map((p) => ({ ...p, may: [...p.may] })),
      party,
      /**
       * The page's timing (`[{host, at, last, count, files, scripts,
       * reads, others}]`, runner/agent.js) split by the rules for the page's
       * own domains and its third parties: `files`, what they let through (a
       * host's files, reads and others under the institutions' own domains,
       * decisions 29 and 31; a third party's scripts, and reads where it may);
       * `blocked`, the rest (the hosts the manifest declares among them, left to the caller).
       */
      split(page) {
        const blocked = [];
        const files = [];
        const count = (e, kind) => Number(e[kind]) || 0;
        const passed = (e) => {
          if (ownHost(e.host)) return count(e, 'files') + count(e, 'reads') + count(e, 'others');
          const p = party(e.host);
          if (p === undefined) return 0;
          return p.may.reduce((n, m) => n + count(e, m), 0);
        };
        for (const e of Array.isArray(page) ? page : []) {
          const n = Math.min(passed(e), e.count);
          if (n > 0) files.push({ host: e.host, at: e.at, last: e.last, count: n });
          if (e.count > n) blocked.push({ host: e.host, at: e.at, last: e.last, count: e.count - n });
        }
        return { blocked, files };
      },
      async addTab(tabId) {
        tabs.add(tabId);
        const more = tabRules(manifest, tabId, first, resource, files);
        ids = [...ids, ...more.map((r) => r.id)];
        await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: more.map((r) => r.id), addRules: more });
      },
      /**
       * What it blocked, each `{host, method, at, write}`, a known page
       * write with its entry (`known`), a write with its `path` and `query`
       * (whether it had one), and `own` when `isOwn(method, url)` (the URL
       * it started as) says the background sent it for the adapter.
       */
      blocked: (isOwn = () => false) => records.map(({ host, method, at, write, known, where, url }) => ({
        host, method, at, write,
        ...(known === undefined ? {} : { known }),
        ...(where === undefined ? {} : where),
        ...(isOwn(method, url) ? { own: true } : {}),
      })),
      /**
       * Whether the request by `method` to `url` in tab `tabId`, or a hop it
       * was redirected to, was blocked at or after `since` (ms): another
       * request blocked meanwhile (the page's tracker) doesn't count.
       */
      blockedFor: (tabId, since, method, url) => blockedHost(tabId, since, method, url) !== null,
      /**
       * The host where `blockedFor`'s request was blocked: its own, or that
       * of the hop it was redirected to; null when it wasn't.
       */
      blockedHost,
      /**
       * The hosts the site sent the run's tab to that the guard kept it
       * from (a navigation of its top frame it blocked: Firefox keeps the
       * page, a sign-in page elsewhere never loads), first first.
       */
      sentAway: () => [...away],
      async remove() {
        await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
        await env.sleep(SETTLE_MS);
        for (const [event, fn] of listeners) event.removeListener(fn);
      },
    };
  }

  /** Clears every rule id the guard may have left (a background that stopped mid-run). */
  async function clear(api) {
    const left = await api.declarativeNetRequest.getSessionRules();
    const ids = left.map((r) => r.id).filter((id) => id >= FIRST_ID);
    if (ids.length > 0) await api.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
  }

  return {
    FIRST_ID, RUN_IDS, READS, RESOURCE_TYPES, FILE_TYPES, OWN_TYPES, MAY, MAY_DEFAULT, MAY_TYPES, BLOCKED_ERRORS, RESERVED_HOSTS, NETWORK_ERRORS, RECORDS, SETTLE_MS, OVERRIDE_PARAMETER, QUERY_WRITE,
    SEGMENT, hostName, hostNames, pathPattern, placeholders, uncalled, narrowed, headerMap,
    resourceTypes, hostPattern, readFilter, hostFilter, writeFilter, writeConditions, domains, under, ownDomains, filesOf, httpsGet, ownFile, partyCovers, thirdParties, partyTypes, partyRequest, thirdPartyProblems, problemsText, partiesOf, headerDomains, scopeRules, rules, tabRules,
    bodyText, verdict, overrides, initiatorHost, subjectOrganisation, certificateOrganisation, whereOf, isWrite, install, clear,
  };
});
