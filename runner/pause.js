// Il Conto extension: the person's pause, the kill switch (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The person can use a supported bank's or store's site without the
// extension, without turning it off (the user's addition of 2026-11-24):
// "Pause on this site" (the institution's domains) or "Pause everywhere",
// until they resume, for an hour, or until the browser restarts. While a
// site is paused nothing of the extension runs on its pages: no content
// script or user script goes in (runner/injection.js), no guard rule or
// header capture applies, no run starts, and a run going on there stops.
//
// The pauses are kept in the extension's own storage only, never synced:
// `storage.local`, and `storage.session` for the ones that end when the
// browser restarts (it forgets them itself).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoPause = api;
})(globalThis, () => {
  'use strict';

  const KEY = 'ilconto.pause';
  const HOUR_MS = 60 * 60_000;
  /** How long a pause lasts: until the person resumes, an hour, or until the browser restarts. */
  const UNTIL = ['resume', 'hour', 'restart'];
  /** What a run skipped for a pause says, in the run's report. */
  const SKIPPED = 'paused by you in the extension';

  /** Whether `host` is the domain `pattern` names (`x`, or `*.x` for hosts under x). */
  function matches(pattern, host) {
    const name = String(host).toLowerCase().replace(/\.$/, '');
    return pattern.startsWith('*.') ? name.endsWith(pattern.slice(1)) : name === pattern;
  }

  const hostOf = (url) => {
    try {
      return new URL(url).hostname;
    } catch {
      return null;
    }
  };

  /** A pause's id: its domains, sorted. */
  const idOf = (domains) => [...domains].sort().join(' ');

  const empty = () => ({ everywhere: null, sites: {} });

  /** Whether a pause still holds at `now` (ms). */
  const holds = (entry, now) => entry !== null && entry !== undefined && (typeof entry.until !== 'number' || entry.until > now);

  /**
   * The site a page on `host` belongs to, among `groups` ({label, domains}:
   * the adapters' institutions and hosts, the existing content scripts'):
   * every group naming the host, its domains together, and the adapters
   * among them (a group's `adapter`, {id, name}: their Details links). Null
   * for a site the extension doesn't support.
   */
  function siteFor(host, groups) {
    const found = groups.filter((g) => g.domains.some((d) => matches(d, host)));
    if (found.length === 0) return null;
    const adapters = [...new Map(found.filter((g) => g.adapter).map((g) => [g.adapter.id, g.adapter])).values()];
    return { label: found[0].label, domains: [...new Set(found.flatMap((g) => g.domains))].sort(), adapters };
  }

  /**
   * The pause over `env` ({api, now()}): `ready` once read; `paused(host)`
   * answers the pause holding there, or null.
   */
  function createPause(env) {
    const { api } = env;
    const areas = { local: api.storage.local, session: api.storage.session };
    let kept = { local: empty(), session: empty() };

    async function read() {
      const [local, session] = await Promise.all([areas.local.get(KEY), areas.session.get(KEY)]);
      kept = { local: local[KEY] || empty(), session: session[KEY] || empty() };
    }
    // A read that failed (the browser aborted it) is read again when next
    // asked for, never kept failed: what is paused is always known again.
    let reading = read();
    const load = () => {
      reading = reading.catch(() => read());
      return reading;
    };

    async function write(area) {
      await areas[area].set({ [KEY]: kept[area] });
    }

    /** The pauses holding now: `{everywhere, sites}`, each with its area. */
    function view() {
      const now = env.now();
      const everywhere = ['session', 'local'].map((a) => kept[a].everywhere).find((e) => holds(e, now)) || null;
      const sites = [];
      for (const area of ['session', 'local']) {
        for (const [id, entry] of Object.entries(kept[area].sites)) if (holds(entry, now)) sites.push({ id, ...entry });
      }
      return { everywhere, sites };
    }

    /** The pause holding on `host`: `{scope: 'everywhere'}`, `{scope: 'site', id, label}`, or null. */
    function paused(host) {
      const now = view();
      if (now.everywhere) return { scope: 'everywhere', until: now.everywhere.until };
      const site = now.sites.find((s) => s.domains.some((d) => matches(d, host)));
      return site ? { scope: 'site', id: site.id, label: site.label, until: site.until } : null;
    }

    /** Whether a request is paused: its URL's host, or the page it came from. */
    function pausedRequest(details) {
      return [details.url, details.initiator, details.documentUrl, details.originUrl]
        .map(hostOf).some((host) => host !== null && paused(host) !== null);
    }

    const untilOf = (until) => {
      if (!UNTIL.includes(until)) throw new Error(`a pause lasts until ${UNTIL.join(', ')}`);
      return until === 'hour' ? env.now() + HOUR_MS : until;
    };
    const areaOf = (until) => (until === 'restart' ? 'session' : 'local');

    async function drop(id) {
      for (const area of ['local', 'session']) {
        if (id === 'everywhere') kept[area].everywhere = null;
        else delete kept[area].sites[id];
        await write(area);
      }
    }

    return {
      /** Once the pauses are read (again, after a read that failed). */
      get ready() {
        return load();
      },
      view,
      paused,
      pausedRequest,
      /** Pauses `site` ({label, domains}) for `until`: answers its id. */
      async pauseSite(site, until) {
        await load();
        const value = untilOf(until);
        const id = idOf(site.domains);
        await drop(id);
        kept[areaOf(until)].sites[id] = { label: site.label, domains: [...site.domains].sort(), until: value };
        await write(areaOf(until));
        return id;
      },
      async pauseEverywhere(until) {
        await load();
        const value = untilOf(until);
        await drop('everywhere');
        kept[areaOf(until)].everywhere = { until: value };
        await write(areaOf(until));
      },
      /** Ends the pause `id` (a site's, or 'everywhere'). */
      async resume(id) {
        await load();
        await drop(String(id));
      },
      /** Forgets the pauses whose hour is over: answers them (`{id, domains}`, null domains for everywhere). */
      async prune() {
        await load();
        const now = env.now();
        const ended = [];
        for (const area of ['local', 'session']) {
          const k = kept[area];
          const before = ended.length;
          if (k.everywhere && !holds(k.everywhere, now)) {
            k.everywhere = null;
            ended.push({ id: 'everywhere', domains: null });
          }
          for (const [id, entry] of Object.entries(k.sites)) {
            if (!holds(entry, now)) {
              delete k.sites[id];
              ended.push({ id, domains: entry.domains });
            }
          }
          if (ended.length > before) await write(area);
        }
        return ended;
      },
      /** When the next timed pause ends (ms), or null. */
      nextEnd() {
        const now = view();
        const ends = [now.everywhere, ...now.sites].filter((e) => e && typeof e.until === 'number').map((e) => e.until);
        return ends.length === 0 ? null : Math.min(...ends);
      },
    };
  }

  return { KEY, HOUR_MS, UNTIL, SKIPPED, matches, hostOf, idOf, holds, siteFor, createPause };
});
