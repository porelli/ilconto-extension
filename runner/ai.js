// Il Conto extension: building and repairing adapters with the household's
// AI, switched on by the person (ADR-1180 decision 1, ADR-1185).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// AI is off until the person turns it on, on the adapters page ("Build and
// repair adapters with your Il Conto's AI"), and is only offered once the
// extension is connected to an Il Conto: the model call goes through that
// Il Conto's endpoint only (its ADR-1135), never a provider or key of the
// extension's. Turning it on connects again for the `adapters:build` scope
// (runner/ilconto.js). Off, no AI button shows anywhere, and every run,
// export and update works as before: runs never call a model.
//
// The site-check etiquette's numbers (ADR-1185) live here too: a build's
// requests to the site paced 5 seconds apart, its check runs reading four
// weeks back, and at most three builds a day per site, counted here (on top
// of Il Conto's own daily limit per person).
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoAi = api;
})(globalThis, (I18n) => {
  'use strict';

  /** The person's switch: `{on}`. */
  const KEY = 'ilconto.ai';
  /** Each site's builds of the last day: `{<registrable domain>: [ms, ...]}`. */
  const BUILDS = 'ilconto.ai.builds';
  /** The least time between two of a build's requests to the site (ADR-1185 decision 2). */
  const PACE_MS = 5000;
  /** How far back a check run reads (ADR-1185 decision 3). */
  const CHECK_WINDOW_DAYS = 28;
  /** The most builds a day per site, counted in the extension (ADR-1185 decision 5). */
  const SITE_BUILDS_A_DAY = 3;
  const DAY_MS = 24 * 60 * 60 * 1000;

  /** The check run's `since`: the day `CHECK_WINDOW_DAYS` before `ms`, as YYYY-MM-DD (UTC). */
  const checkSince = (ms) => new Date(ms - CHECK_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);

  /**
   * The switch and the counts over `env`: { local (storage.local's
   * get/set), now() (ms), scopes() (the connection's, runner/ilconto.js),
   * connected() }.
   */
  function createAi(env) {
    const read = async (key) => (await env.local.get(key))[key];
    /** Each site's builds still within a day of now. */
    async function recent() {
      const kept = (await read(BUILDS)) || {};
      const out = {};
      for (const [site, times] of Object.entries(kept)) {
        const live = (Array.isArray(times) ? times : []).filter((t) => env.now() - t < DAY_MS);
        if (live.length > 0) out[site] = live;
      }
      return out;
    }
    const ai = {
      /** Whether the person turned AI on, and whether the connection may build (its scope). */
      async state() {
        const on = ((await read(KEY)) || {}).on === true;
        const connected = await env.connected();
        const scopes = connected ? await env.scopes() : [];
        return { on, connected, scope: scopes.includes('adapters:build') };
      },
      /** Turns AI on or off (`on`); on only once connected to an Il Conto. */
      async set(on) {
        if (on === true && !(await env.connected())) throw I18n.fail('not_connected', 'error_ai_connect_first');
        await env.local.set({ [KEY]: { on: on === true } });
        return ai.state();
      },
      /** Whether AI is on: a build refused otherwise. */
      async required() {
        const state = await ai.state();
        if (!state.on) throw I18n.fail('disabled', 'error_ai_off');
        return state;
      },
      /** How many builds `site` had in the last day. */
      async count(site) {
        return ((await recent())[site] || []).length;
      },
      /** Counts one more build of `site`, refused past the day's three (ADR-1185 decision 5). */
      async take(site) {
        const kept = await recent();
        const times = kept[site] || [];
        if (times.length >= SITE_BUILDS_A_DAY) throw I18n.fail('site_limit', 'error_build_site_limit', { site, n: SITE_BUILDS_A_DAY });
        kept[site] = [...times, env.now()];
        await env.local.set({ [BUILDS]: kept });
        return kept[site].length;
      },
    };
    return ai;
  }

  return { KEY, BUILDS, PACE_MS, CHECK_WINDOW_DAYS, SITE_BUILDS_A_DAY, DAY_MS, checkSince, createAi };
});
