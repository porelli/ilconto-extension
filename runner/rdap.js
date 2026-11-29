// Il Conto extension: who registered a domain, asked on demand (ADR-1002,
// decision 17; the user's request of 2026-11-25).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A "Who owns it?" in a run's domains (runner/activity-ui.js) asks the
// registry of the domain's top-level domain over RDAP (RFC 9083): the
// registry's server is the one IANA's bootstrap file names for it
// (data.iana.org/rdap/dns.json, RFC 9224), read again once a week. Only
// when the person clicks, and only from the background: never from the
// bank's tab, never while a run goes on (the guard holds the extension's
// own requests then, ADR-1002 decision 3). What goes out is the domain
// alone, in the path of a GET with no cookie, no credentials and no
// referrer; nothing of the page that reached it.
//
// The fetch has its own allowlist: the bootstrap's own address, and the
// RDAP servers the bootstrap names (https only); 10 s at most, and at most
// LIMIT bytes of an answer (BOOTSTRAP_LIMIT of the bootstrap file, whose
// 71 KB of 2026-11-25 is past LIMIT). An answer is kept a day per domain
// (`storage.local`), so asking again goes nowhere.
//
// The domain asked for is the registrable one: the institution's or the
// third party's domain the manifest names when the host is under it; else
// the host's last two labels, then three, then four, until the registry
// knows one (a registry answers 404 for a public suffix such as co.uk). It
// doesn't use the Public Suffix List the guard's rule for the page's own
// files has (ADR-1002 decision 29).
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoRdap = api;
})(globalThis, (I18n) => {
  'use strict';

  /** IANA's bootstrap file for domains (RFC 9224). The test build points this at a synthetic one. */
  const BOOTSTRAP = 'https://data.iana.org/rdap/dns.json';
  /** Where the bootstrap, the answers and the person's consent are kept (`storage.local`). */
  const KEYS = { bootstrap: 'ilconto.rdap.bootstrap', answers: 'ilconto.rdap.answers', consent: 'ilconto.rdap.consent' };
  const DAY_MS = 86_400_000;
  /** How long the bootstrap is kept before it is read again. */
  const BOOTSTRAP_MS = 7 * DAY_MS;
  /** How long an answer is kept. */
  const ANSWER_MS = DAY_MS;
  const TIMEOUT_MS = 10_000;
  /** The most of an RDAP answer read. */
  const LIMIT = 64 * 1024;
  /** The most of the bootstrap file read. */
  const BOOTSTRAP_LIMIT = 256 * 1024;
  /** The most labels a domain asked for has (`bank.example.co.uk`'s four). */
  const LABELS = 4;
  /** The most answers kept at once. */
  const ANSWERS = 500;
  /** What a registry writes in place of a registrant it doesn't publish. */
  const WITHHELD = /redact|privacy|withheld|not disclosed|data protected|gdpr|statutory masking|non-public/i;

  class RdapError extends Error {
    constructor(code, message, detail = {}) {
      super(I18n.word(I18n.BASE, message));
      if (I18n.isCoded(message)) Object.assign(this, { word: message.word, params: message.params });
      this.name = 'RdapError';
      this.code = code;
      Object.assign(this, detail);
    }
  }

  /** `host` as asked for: lower case, no trailing dot. */
  const normal = (host) => String(host).toLowerCase().replace(/\.$/, '');
  const under = (host, domain) => host === domain || host.endsWith(`.${domain}`);
  const LDH = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

  /**
   * The domains to ask for `host`, in order: `hint` (a registrable domain
   * the manifest names) when the host is under it; else its last two
   * labels, then three, then four. None for what isn't a domain name.
   */
  function candidates(host, hint = null) {
    const name = normal(host);
    if (!LDH.test(name)) return [];
    if (hint !== null && LDH.test(normal(hint)) && under(name, normal(hint))) return [normal(hint)];
    const labels = name.split('.');
    const out = [];
    for (let n = 2; n <= Math.min(labels.length, LABELS); n += 1) out.push(labels.slice(-n).join('.'));
    return out;
  }

  /** The bootstrap's services, checked: [[labels], [https base URLs]]. */
  function services(file) {
    if (!file || !Array.isArray(file.services)) throw new RdapError('bootstrap_invalid', I18n.coded('error_rdap_bootstrap_invalid'));
    return file.services
      .filter((s) => Array.isArray(s) && Array.isArray(s[0]) && Array.isArray(s[1]))
      .map(([labels, urls]) => [
        labels.filter((l) => typeof l === 'string').map(normal),
        urls.filter((u) => typeof u === 'string' && u.startsWith('https://')).map((u) => (u.endsWith('/') ? u : `${u}/`)),
      ])
      .filter(([labels, urls]) => labels.length > 0 && urls.length > 0);
  }

  /** The RDAP server the bootstrap names for `domain` (its longest matching entry), or null. */
  function serverFor(list, domain) {
    let best = null;
    for (const [labels, urls] of list) {
      for (const label of labels) {
        if (under(domain, label) && domain !== label && (best === null || label.length > best.label.length)) best = { label, url: urls[0] };
      }
    }
    return best === null ? null : best.url;
  }

  /**
   * Whether the lookup may fetch `url`: the bootstrap's own address, or a
   * URL under one of the RDAP servers `list` names; https only, never with
   * a user name or password.
   */
  function allowed(url, list, bootstrap = BOOTSTRAP) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return false;
    if (parsed.href === bootstrap) return true;
    return list.some(([, urls]) => urls.some((base) => parsed.href.startsWith(base)));
  }

  /** Every entity of an RDAP object, nested ones too. */
  function entities(object, out = []) {
    for (const entity of Array.isArray(object && object.entities) ? object.entities : []) {
      if (entity && typeof entity === 'object') {
        out.push(entity);
        entities(entity, out);
      }
    }
    return out;
  }

  const roleOf = (role) => (e) => Array.isArray(e.roles) && e.roles.includes(role);

  /** A vCard property's text (jCard, RFC 7095): `org` may be a list of units. */
  function vcard(entity, name) {
    const card = Array.isArray(entity.vcardArray) && Array.isArray(entity.vcardArray[1]) ? entity.vcardArray[1] : [];
    const found = card.find((p) => Array.isArray(p) && p[0] === name);
    if (found === undefined) return null;
    const value = Array.isArray(found[3]) ? found[3].filter((v) => typeof v === 'string').join(', ') : found[3];
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
  }

  /** Whether the answer says a registrant's field was redacted (RFC 9537's `redacted`). */
  function redactedSaid(answer) {
    return Array.isArray(answer.redacted) && answer.redacted.some((r) => r && /registrant/i.test(JSON.stringify(r.name || '')));
  }

  /**
   * What an RDAP answer for a domain says, for the person: its name, the
   * registrant organisation if published (`registrant`, and `withheld`:
   * 'published', 'redacted' when the registry says it hid it, or
   * 'absent'), the registrar's name and the registration day.
   */
  function parse(answer, asked) {
    if (!answer || typeof answer !== 'object' || answer.objectClassName !== 'domain') throw new RdapError('not_rdap', I18n.coded('error_rdap_not_domain'));
    const all = entities(answer);
    const registrant = all.find(roleOf('registrant'));
    let organisation = null;
    let withheld = 'absent';
    if (registrant !== undefined) {
      const org = vcard(registrant, 'org') || (vcard(registrant, 'kind') === 'org' ? vcard(registrant, 'fn') : null);
      if (org !== null && !WITHHELD.test(org)) {
        organisation = org;
        withheld = 'published';
      } else withheld = 'redacted';
    }
    if (withheld !== 'published' && redactedSaid(answer)) withheld = 'redacted';
    const registrar = all.find(roleOf('registrar'));
    const event = (Array.isArray(answer.events) ? answer.events : []).find((e) => e && e.eventAction === 'registration');
    const day = event && typeof event.eventDate === 'string' && !Number.isNaN(Date.parse(event.eventDate)) ? new Date(event.eventDate).toISOString().slice(0, 10) : null;
    return {
      domain: typeof answer.ldhName === 'string' ? answer.ldhName.toLowerCase() : asked,
      registrant: organisation,
      withheld,
      registrar: registrar === undefined ? null : vcard(registrar, 'fn'),
      registered: day,
    };
  }

  /** A response's body as JSON, `limit` bytes at most. */
  async function readLimited(response, limit) {
    const length = Number(response.headers.get('content-length'));
    if (length > limit) throw new RdapError('too_large', I18n.coded('error_rdap_too_large', { limit }));
    const reader = response.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new RdapError('too_large', I18n.coded('error_rdap_too_large', { limit }));
      }
      parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.byteLength;
    }
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new RdapError('not_rdap', I18n.coded('error_rdap_not_json'));
    }
  }

  /**
   * The lookup over `env`: { fetch, local (storage.local), now() (ms),
   * busy() (a run goes on), setTimeout, clearTimeout, bootstrap (its URL) }.
   */
  function createLookup(env) {
    const bootstrapUrl = env.bootstrap || BOOTSTRAP;
    const read = async (key) => (await env.local.get(key))[key];

    /** GET `url` if the allowlist has it: its status and its JSON (null for a status but 200). */
    async function get(url, list, limit) {
      if (!allowed(url, list, bootstrapUrl)) throw new RdapError('not_allowed', I18n.coded('error_rdap_not_allowed', { url }));
      const controller = new AbortController();
      const timer = env.setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        const response = await env.fetch(url, {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          headers: { accept: 'application/rdap+json, application/json' },
          signal: controller.signal,
        });
        if (response.status !== 200) return { status: response.status, json: null };
        return { status: 200, json: await readLimited(response, limit) };
      } catch (error) {
        if (error instanceof RdapError) throw error;
        if (controller.signal.aborted) throw new RdapError('timeout', I18n.coded('error_rdap_timeout', { seconds: TIMEOUT_MS / 1000 }));
        throw new RdapError('unreachable', I18n.coded('error_rdap_unreachable'));
      } finally {
        env.clearTimeout(timer);
      }
    }

    /** IANA's list, as kept (read again once a week; the old one kept if that fails). */
    async function bootstrap() {
      const kept = await read(KEYS.bootstrap);
      if (kept && env.now() - kept.at < BOOTSTRAP_MS) return kept.services;
      try {
        const got = await get(bootstrapUrl, [], BOOTSTRAP_LIMIT);
        if (got.status !== 200) throw new RdapError('bootstrap_unreachable', I18n.coded('error_rdap_bootstrap_status', { status: got.status }));
        const list = services(got.json);
        await env.local.set({ [KEYS.bootstrap]: { at: env.now(), services: list } });
        return list;
      } catch (error) {
        if (kept) return kept.services;
        throw error;
      }
    }

    /** The answers kept, those older than a day let go. */
    async function answers() {
      const kept = (await read(KEYS.answers)) || {};
      const out = {};
      for (const [domain, entry] of Object.entries(kept)) if (env.now() - entry.at < ANSWER_MS) out[domain] = entry;
      return out;
    }

    async function keepAnswer(domain, result) {
      const kept = await answers();
      kept[domain] = { at: env.now(), result };
      const newest = Object.entries(kept).sort((a, b) => b[1].at - a[1].at).slice(0, ANSWERS);
      await env.local.set({ [KEYS.answers]: Object.fromEntries(newest) });
    }

    return {
      /**
       * Who registered `host`'s domain: `{status: 'done', result}` (kept a
       * day), or `{status: 'ask', server, domain}` the first time, before
       * the person said yes (`consent`). `hint` is the registrable domain
       * the manifest names, when the host is under it.
       */
      async lookup(host, { hint = null, consent = false } = {}) {
        const list = candidates(host, hint);
        if (list.length === 0) throw new RdapError('no_domain', I18n.coded('error_rdap_no_domain', { host }));
        const kept = await answers();
        for (const domain of list) if (kept[domain]) return { status: 'done', result: { ...kept[domain].result, kept: true } };
        if (env.busy()) throw new RdapError('busy', I18n.coded('error_rdap_busy'));
        const registries = await bootstrap();
        const tld = list[0].split('.').pop();
        const first = serverFor(registries, list[0]);
        if (first === null) throw new RdapError('no_registry', I18n.coded('error_rdap_no_registry', { tld }), { tld });
        if ((await read(KEYS.consent)) !== true) {
          if (!consent) return { status: 'ask', server: new URL(first).host, domain: list[0] };
          await env.local.set({ [KEYS.consent]: true });
        }
        for (const domain of list) {
          const server = serverFor(registries, domain);
          const url = `${server}domain/${domain}`;
          const got = await get(url, registries, LIMIT);
          if (got.status === 404) continue;
          if (got.status !== 200) throw new RdapError('failed', I18n.coded('error_rdap_status', { status: got.status }), { status: got.status });
          const result = { ...parse(got.json, domain), server: new URL(server).host, url, at: new Date(env.now()).toISOString() };
          await keepAnswer(domain, result);
          return { status: 'done', result };
        }
        throw new RdapError('not_found', I18n.coded('error_rdap_not_found', { domain: list[0] }), { domain: list[0] });
      },
    };
  }

  return {
    BOOTSTRAP, KEYS, DAY_MS, BOOTSTRAP_MS, ANSWER_MS, TIMEOUT_MS, LIMIT, BOOTSTRAP_LIMIT, LABELS, ANSWERS, WITHHELD,
    RdapError, candidates, services, serverFor, allowed, entities, vcard, redactedSaid, parse, readLimited, createLookup,
  };
});
