// Il Conto extension: the person's Il Conto, signed in to and sent to
// (ADR-1005).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Export to Il Conto" (the bank-adapters design, goal 5):
// - sign-in with Il Conto's first-party OAuth client `ilconto-extension`
//   through the device grant (RFC 8628, ADR-0050), scope `import:write` only:
//   the extension shows a code and opens the instance's own page, where the
//   person, signed in there, approves it; the extension then holds an access
//   token (an hour) and a refresh token (rotated at each refresh);
// - the instance is the one address the person typed: https, or http on
//   this computer (127.0.0.1, localhost, [::1]), a bare host taken as https
//   (the page shows the address it will use); the extension asks the
//   browser for that origin only, sends no cookie there, follows no
//   redirect, and opens only that origin's verification page;
// - what a run read goes to the import API: records and balances as review
//   batches with the adapter's provenance (ADR-0991), grants to the grants
//   import, receipts as `ilconto.receipts` files, each with the adapter's
//   provenance and the run's network report (ADR-1037), once: a field of a
//   batch or the grants, a receipts file's after it, with its source run (a
//   refusal names the field at fault, so a refused report is told apart);
// - before a run to Il Conto of an adapter declaring `known` (Il Conto's
//   ADR-1283, ADR-1329), what Il Conto already has of its stores, with the
//   same import token: ids only, asked before the run's guard goes on;
// - for "Add sources" (ADR-1350), with the same token: the institutions the
//   person has accounts with (Il Conto's ADR-1352), and the adapters that
//   brought their data and those they stopped suggesting (ADR-1353), the
//   extension saying which adapter brought data after each run Il Conto took;
// - several browsers link to one Il Conto, each its own grant (2026-11-28):
//   every connect sends `installation_id`, a random id this installation
//   makes once (crypto.randomUUID) and keeps in its local storage
//   (`ilconto.installation`, kept through a disconnect or a sign-out), so
//   linking the same browser again replaces its own grant there and no other;
//   and `installation_name`, "<browser> on <OS>" (such as "Firefox on macOS"),
//   the name Il Conto lists it under: the browser's and the system's names
//   only, no version, host name or user agent.
// Building and repairing adapters with the household's AI (ADR-1180 decision
// 1, Il Conto's ADR-1135 decision 3) needs a scope of its own,
// `adapters:build`: asked with `import:write` when the person turns AI on
// (`connect(input, {build: true})`), so a connection made before connects
// again to gain it; `scopes()` says what the kept one may. The build
// endpoint's calls (`buildStart`, `buildStep`, `buildEnd`) answer Il Conto's
// outcomes by their code (`body.code`, else `body.error`), each said in the
// extension's words with its fix (`missing_scope`: connect again).
// The tokens are kept in the extension's local storage; "Disconnect"
// revokes the refresh token and forgets both. While an adapter runs, the
// guard blocks every request of the extension's outside a tab, these too: a
// connect is refused, saying so, and a sign-in waiting for approval isn't
// asked about until the run ends (it stays pending).
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoServer = api;
})(globalThis, (I18n) => {
  'use strict';

  const CLIENT_ID = 'ilconto-extension';
  const SCOPE = 'import:write';
  /** The scope building and repairing adapters needs (Il Conto's ADR-1135 decision 3). */
  const BUILD_SCOPE = 'adapters:build';
  /**
   * The build endpoint's outcomes said in the extension's words (ADR-1135
   * decision 6): each its own key, `error_build_<code>`; another code is
   * said as Il Conto said it.
   */
  const BUILD_WORDS = {
    missing_scope: 'error_build_missing_scope',
    module_off: 'error_build_module_off',
    ai_unavailable: 'error_build_ai_unavailable',
    needs_confirmation: 'error_build_needs_confirmation',
    values: 'error_build_values',
    too_large: 'error_build_too_large',
    step_limit: 'error_build_step_limit',
    daily_limit: 'error_build_daily_limit',
    busy: 'error_build_busy',
    no_build: 'error_build_no_build',
    ai_failed: 'error_build_ai_failed',
  };
  const BUILD_OUTCOMES = Object.keys(BUILD_WORDS);
  const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
  /** Where the connection is kept: the instance, its tokens. */
  const KEY = 'ilconto.server';
  /** The sign-in waiting for the person's approval (its device code), for this browser session. */
  const PENDING = 'ilconto.server.pending';
  /**
   * How long a request to the instance may take before it counts as not
   * answering (`unreachable`, as a refused connection does): a minute and a
   * half for a small call (a token, the version, a run's network report);
   * ten minutes for an import (a review batch, grants, a receipts file),
   * which Il Conto may still be working through when a long history or a
   * large file takes it more than 90 seconds (given up then, it would say
   * "didn't answer" while the data lands), and for a build step, which
   * waits on the household's model. Ten minutes whatever an import's size:
   * Il Conto's time goes with its rows and its own load, not its bytes.
   */
  const SEND_MS = 90_000;
  const IMPORT_MS = 600_000;
  const BUILD_MS = 600_000;
  /** Most institutions one question of `GET /api/v1/import/institutions` names (Il Conto's ADR-1352). */
  const MAX_INSTITUTIONS = 64;
  /** A token this close to its end is refreshed before it is used. */
  const EARLY_MS = 60_000;
  const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
  /** This installation's id, made once and never forgotten (not by a disconnect, nor a sign-out). */
  const INSTALLATION = 'ilconto.installation';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  /** Chromium's brands (navigator.userAgentData), the first one present naming the browser. */
  const BRANDS = [['Microsoft Edge', 'Edge'], ['Google Chrome', 'Chrome'], ['Brave', 'Brave'], ['Opera', 'Opera']];
  /** runtime.getPlatformInfo()'s `os`, named. */
  const SYSTEMS = { mac: 'macOS', win: 'Windows', linux: 'Linux', cros: 'ChromeOS', android: 'Android', openbsd: 'OpenBSD', fuchsia: 'Fuchsia' };

  /**
   * An error of the connection's, with a stable code, and the input field Il
   * Conto named, if any; `message` its words (runner/i18n.js's coded
   * message: a page words it in its language), its message English.
   */
  class ServerError extends Error {
    constructor(code, message, field = null) {
      super(I18n.word(I18n.BASE, message));
      if (I18n.isCoded(message)) Object.assign(this, { word: message.word, params: message.params });
      this.name = 'ServerError';
      this.code = code;
      this.field = field;
    }
  }

  /** An answer's outcome code: Il Conto's core says it as `code`, a module as `error` (the contract's amendment). */
  const outcomeOf = (body) => (body && typeof body.code === 'string' ? body.code : body && typeof body.error === 'string' ? body.error : null);

  /** A scheme the person typed ("https://", "http://", "ftp://"...): without one, the address is a bare host. */
  const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

  /**
   * The instance the person typed, as its base URL (no trailing slash): https,
   * or http on this computer; no user, query or fragment. A bare host
   * ("money.example.com", "money.example.com:8443/ilconto") is taken as
   * https: a host with a dot in its name, on this computer or in brackets
   * (an IPv6 address), so a word ("nonsense") isn't taken for one. Its path
   * is kept (Il Conto behind a sub-path).
   */
  function baseUrl(input) {
    const text = String(input).trim();
    const bare = !SCHEME.test(text);
    let url;
    try {
      url = new URL(bare ? `https://${text}` : text);
    } catch {
      throw new ServerError('url_invalid', I18n.coded('error_server_not_address'));
    }
    if (bare && !url.hostname.includes('.') && !url.hostname.startsWith('[') && !LOOPBACK.has(url.hostname)) {
      throw new ServerError('url_invalid', I18n.coded('error_server_not_address'));
    }
    const loopback = LOOPBACK.has(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      throw new ServerError('url_invalid', I18n.coded('error_server_not_https'));
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new ServerError('url_invalid', I18n.coded('error_server_address_only'));
    }
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  }

  /**
   * The browser's match pattern for an instance's host: no port (a pattern
   * matches every port of its host; Firefox takes none with a port).
   */
  const originPattern = (base) => {
    const url = new URL(base);
    return `${url.protocol}//${url.hostname}/*`;
  };

  /**
   * The name Il Conto lists this installation under, "<browser> on <OS>",
   * from `platform`: { firefox (getBrowserInfo exists), name (its `name`),
   * brands (userAgentData's brand names), os (getPlatformInfo's) }. Only
   * those names: a Firefox's own name is kept to letters, digits and spaces.
   */
  function installationName(platform) {
    const { firefox, name, brands, os } = platform || {};
    let browser = 'Browser';
    if (firefox) {
      const plain = String(name || '').replace(/[^A-Za-z0-9 ]/g, '').trim().slice(0, 40);
      browser = plain || 'Firefox';
    } else if (Array.isArray(brands) && brands.length > 0) {
      const known = BRANDS.find(([brand]) => brands.includes(brand));
      browser = known ? known[1] : 'Chromium';
    }
    const system = Object.hasOwn(SYSTEMS, os) ? SYSTEMS[os] : null;
    return system === null ? browser : `${browser} on ${system}`;
  }

  /** An answer's JSON, or null. */
  async function json(response) {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  /** What an error answer of Il Conto's says, plainly. */
  function said(status, body) {
    const message = body && (body.message || body.error_description || body.error);
    // Il Conto's own words, as it gave them.
    return message ? I18n.coded('error_server_answered_said', { status, message: String(message) }) : I18n.coded('error_server_answered', { status });
  }

  /**
   * The connection over `env`: { fetch, local (get/set/remove), session
   * (get/set/remove), permitted(origins), now() (ms), busy() (an adapter
   * runs), randomUUID(), platform() (the browser's and system's names, as
   * installationName takes them) }.
   */
  function createServer(env) {
    async function kept() {
      return (await env.local.get(KEY))[KEY] || null;
    }

    /** This installation's id: the kept one, else a new one, kept. */
    async function installationId() {
      const id = (await env.local.get(INSTALLATION))[INSTALLATION];
      if (typeof id === 'string' && UUID.test(id)) return id;
      const made = String(env.randomUUID()).toLowerCase();
      await env.local.set({ [INSTALLATION]: made });
      return made;
    }

    /** This installation's name; "Browser" when the browser won't say. */
    async function name() {
      try {
        return installationName(await env.platform());
      } catch {
        return installationName(null);
      }
    }

    /**
     * A request to the instance: no cookie, no redirect, and given up after
     * `ms` (`env.timeout(ms)`'s signal, where there is one). Not answering
     * in time is `unreachable`, as a refused connection is.
     */
    async function send(url, init, ms = SEND_MS) {
      const signal = env.timeout ? env.timeout(ms) : null;
      let response;
      try {
        response = await env.fetch(url, { ...init, credentials: 'omit', redirect: 'error', cache: 'no-store', ...(signal ? { signal } : {}) });
      } catch (error) {
        const origin = new URL(url).origin;
        if (error && error.name === 'TimeoutError') throw new ServerError('unreachable', I18n.coded('error_server_timeout', { origin, seconds: String(ms / 1000) }));
        throw new ServerError('unreachable', I18n.coded('error_server_unreachable', { origin, why: error.message }));
      }
      return response;
    }

    const form = (fields) => ({
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    });

    async function allowed(base) {
      if (!(await env.permitted([originPattern(base)]))) {
        throw new ServerError('permission_missing', I18n.coded('error_server_permission', { origin: new URL(base).origin }));
      }
    }

    async function keepTokens(base, tokens, previous, asked) {
      const value = {
        url: base,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token || previous,
        expires_at: env.now() + Number(tokens.expires_in || 3600) * 1000,
        scope: tokens.scope || asked || SCOPE,
        connected_at: new Date(env.now()).toISOString(),
      };
      await env.local.set({ [KEY]: value });
      return value;
    }

    /** The refresh under way, which every call needing one waits for. */
    let refreshing = null;

    /**
     * A fresh access token: the kept one, else refreshed (the refresh token
     * rotates). `refused`, the access token Il Conto just refused, forces a
     * refresh unless another call already replaced it. One refresh at a time:
     * two calls refreshing at once with the same refresh token would have the
     * second refused, as rotated, and sign the person out (seen when the
     * panel's and the export's calls met a refused token together, 2026-12-20).
     */
    async function token(refused = null) {
      const connection = await kept();
      if (connection === null) throw new ServerError('not_connected', I18n.coded('error_not_connected'));
      if (refused !== null && connection.access_token !== refused) return connection;
      if (refused === null && connection.expires_at - EARLY_MS > env.now()) return connection;
      refreshing ||= refresh(connection).finally(() => { refreshing = null; });
      return refreshing;
    }

    async function refresh(connection) {
      await allowed(connection.url);
      const response = await send(`${connection.url}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: connection.refresh_token, client_id: CLIENT_ID }));
      const body = await json(response);
      if (!response.ok) {
        // Revoked, expired or rotated elsewhere: sign in again.
        if (response.status === 400 || response.status === 401) {
          await env.local.remove(KEY);
          throw new ServerError('signed_out', I18n.coded('error_server_signed_out'));
        }
        throw new ServerError('failed', said(response.status, body));
      }
      return keepTokens(connection.url, body, connection.refresh_token, connection.scope);
    }

    /** `method path` with the access token, refreshed once if Il Conto says it is no longer good; `raw` answers a refusal's body as is. */
    async function call(path, init, raw = false, ms = SEND_MS) {
      let connection = await token();
      await allowed(connection.url);
      const attempt = (c) => send(`${c.url}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${c.access_token}` } }, ms);
      let response = await attempt(connection);
      if (response.status === 401) {
        connection = await token(connection.access_token);
        response = await attempt(connection);
      }
      const body = await json(response);
      if (response.ok) return body;
      if (response.status === 401) {
        await env.local.remove(KEY);
        throw new ServerError('signed_out', I18n.coded('error_server_signed_out'));
      }
      if (raw) return { refused: { status: response.status, body } };
      if (response.status === 403 && body && body.code === 'unreviewed_source') {
        throw new ServerError('unreviewed_source', I18n.coded('error_server_unreviewed'));
      }
      throw new ServerError((body && body.code) || 'failed', said(response.status, body), (body && typeof body.field === 'string') ? body.field : null);
    }

    /**
     * One call of the build endpoint (ADR-1135 decision 4): its answer, or
     * its outcome as an error of its code, said with its fix; `rule` and
     * `field` name what Il Conto refused (never its text), `setup` where an
     * admin sets the AI up.
     */
    async function build(path, init) {
      const answered = await call(path, init, true, BUILD_MS);
      if (answered === null || !Object.prototype.hasOwnProperty.call(answered, 'refused')) return answered;
      const { status, body } = answered.refused;
      const code = outcomeOf(body) || 'failed';
      const field = body && typeof body.field === 'string' ? body.field : null;
      const message = BUILD_OUTCOMES.includes(code)
        ? I18n.coded(BUILD_WORDS[code], { field: field || '', rule: (body && typeof body.rule === 'string' && body.rule) || '' })
        : said(status, body);
      const error = new ServerError(BUILD_OUTCOMES.includes(code) ? code : 'failed', message, field);
      error.rule = body && typeof body.rule === 'string' ? body.rule : null;
      error.setup = body && typeof body.setup === 'string' ? body.setup : null;
      throw error;
    }

    /** An import's POST of `value`, given IMPORT_MS. */
    const postJson = (path, value) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) }, false, IMPORT_MS);

    return {
      /** What Settings shows: the instance, the name Il Conto lists this browser under, and a sign-in waiting for approval. */
      async state() {
        const connection = await kept();
        const pending = (await env.session.get(PENDING))[PENDING] || null;
        return {
          connected: connection !== null,
          url: connection === null ? (pending && pending.url) || null : connection.url,
          connected_at: connection === null ? null : connection.connected_at,
          installation_name: await name(),
          pending: pending === null || pending.expires_at <= env.now() ? null : {
            user_code: pending.user_code,
            verification_uri: pending.verification_uri,
            verification_uri_complete: pending.verification_uri_complete,
            interval: pending.interval,
          },
        };
      },

      /**
       * Starts signing in to the instance at `input`: answers the code to
       * show and the instance's page where the person approves it (on the
       * instance's own origin, else refused).
       */
      async connect(input, { build: forBuild = false } = {}) {
        const base = baseUrl(input);
        if (env.busy()) throw new ServerError('busy', I18n.coded('error_server_busy'));
        await allowed(base);
        const installation = { installation_id: await installationId(), installation_name: await name() };
        // With AI on, the scope building adapters needs too (ADR-1135 decision 3).
        const scope = forBuild ? `${SCOPE} ${BUILD_SCOPE}` : SCOPE;
        const response = await send(`${base}/oauth/device_authorization`, form({ client_id: CLIENT_ID, scope, ...installation }));
        const body = await json(response);
        if (!response.ok || body === null) throw new ServerError('failed', said(response.status, body));
        const origin = new URL(base).origin;
        for (const page of [body.verification_uri, body.verification_uri_complete]) {
          let at;
          try {
            at = new URL(page).origin;
          } catch {
            at = null;
          }
          if (at !== origin) throw new ServerError('failed', I18n.coded('error_server_off_origin', { origin }));
        }
        const pending = {
          url: base,
          device_code: body.device_code,
          user_code: body.user_code,
          verification_uri: body.verification_uri,
          verification_uri_complete: body.verification_uri_complete,
          interval: Number(body.interval || 5),
          expires_at: env.now() + Number(body.expires_in || 600) * 1000,
          scope,
        };
        await env.session.set({ [PENDING]: pending });
        return { user_code: pending.user_code, verification_uri: pending.verification_uri, verification_uri_complete: pending.verification_uri_complete, interval: pending.interval };
      },

      /**
       * Asks once whether the person approved: `connected`, `pending` (with
       * the interval to wait; also while an adapter runs, without asking), or
       * an error (`access_denied`, `expired`).
       */
      async poll() {
        const pending = (await env.session.get(PENDING))[PENDING] || null;
        // Another page's poll got the approval first (it keeps the connection, then forgets the
        // sign-in): connected, not "start connecting first" (Firefox's tag gate of 2027-01-01).
        if (pending === null && (await kept()) !== null) return { status: 'connected' };
        if (pending === null) throw new ServerError('not_connecting', I18n.coded('error_server_not_connecting'));
        if (pending.expires_at <= env.now()) {
          await env.session.remove(PENDING);
          throw new ServerError('expired', I18n.coded('error_server_expired'));
        }
        // Asked again once the run ends.
        if (env.busy()) return { status: 'pending', interval: pending.interval };
        await allowed(pending.url);
        const response = await send(`${pending.url}/oauth/token`, form({ grant_type: DEVICE_GRANT, device_code: pending.device_code, client_id: CLIENT_ID }));
        const body = await json(response);
        if (response.ok) {
          await keepTokens(pending.url, body, null, pending.scope);
          await env.session.remove(PENDING);
          return { status: 'connected' };
        }
        const error = body && body.error;
        if (error === 'authorization_pending') return { status: 'pending', interval: pending.interval };
        if (error === 'slow_down') {
          const slower = { ...pending, interval: pending.interval + 5 };
          await env.session.set({ [PENDING]: slower });
          return { status: 'pending', interval: slower.interval };
        }
        await env.session.remove(PENDING);
        if (error === 'access_denied') throw new ServerError('access_denied', I18n.coded('error_server_refused'));
        if (error === 'expired_token') throw new ServerError('expired', I18n.coded('error_server_expired'));
        throw new ServerError('failed', said(response.status, body));
      },

      /** The scopes the kept connection may use (none when there is none). */
      async scopes() {
        const connection = await kept();
        return connection === null ? [] : String(connection.scope || SCOPE).split(/\s+/).filter(Boolean);
      },

      /** Forgets the connection, revoking its refresh token at the instance first (if it answers). */
      async disconnect() {
        const connection = await kept();
        await env.session.remove(PENDING);
        if (connection === null) return;
        await env.local.remove(KEY);
        try {
          if (await env.permitted([originPattern(connection.url)])) {
            await send(`${connection.url}/oauth/revoke`, form({ token: connection.refresh_token, token_type_hint: 'refresh_token', client_id: CLIENT_ID }));
          }
        } catch {
          // Forgotten here either way; the instance lists the grant until it is revoked there.
        }
      },

      /**
       * What the instance says it takes beyond the oldest shape (its open
       * `GET /api/v1/version`'s `capabilities`, Il Conto's fix/live-1129):
       * the optional fields the extension may send it, none from a server
       * that lists none or doesn't answer (it refuses a field it doesn't
       * know, 2026-11-29). Asked before each source's data is sent.
       */
      async capabilities() {
        const connection = await kept();
        if (connection === null) return [];
        try {
          await allowed(connection.url);
          const response = await send(`${connection.url}/api/v1/version`, { method: 'GET', headers: { accept: 'application/json' } });
          const body = response.ok ? await json(response) : null;
          return body && Array.isArray(body.capabilities) ? body.capabilities.filter((c) => typeof c === 'string') : [];
        } catch {
          return [];
        }
      },
      /** The import API's review batch (records and balances of one source). */
      reviewBatch: (batch) => postJson('/api/v1/import/review-batches', batch),
      /**
       * A run's report (`POST /api/v1/import/source-runs`, Il Conto's
       * ADR-1391): how an adapter's run ended, for one that sent no data or
       * ended badly after its review batches; it answers its source run and
       * where Il Conto shows it (`review_path`).
       */
      sourceRun: (body) => postJson('/api/v1/import/source-runs', body),
      /** The import API's grants: `{rows}`, with the adapter's provenance, run source, records' run and network report. */
      grants: (body) => postJson('/api/v1/import/grants', body),
      /** The import API's benefit claims (Il Conto's ADR-1393): `{rows}` (1 to 5,000), with what grants come with. */
      claims: (body) => postJson('/api/v1/import/claims', body),
      /**
       * An `ilconto.receipts` file, as it is; `from` its query (the run
       * source, the adapter's provenance, the records' run it came with).
       */
      receipts(text, from = {}) {
        const query = new URLSearchParams(Object.entries(from).filter(([, v]) => v !== undefined && v !== null)).toString();
        return call(`/api/v1/import/receipts${query ? `?${query}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text }, false, IMPORT_MS);
      },
      /**
       * A run's network report (ADR-1037), kept with its source run `id`:
       * for a run whose outputs went as a receipts file, which has no room
       * for one (Il Conto's ADR-1031).
       */
      /**
       * What the person's Il Conto already has of `manifest`'s stores
       * (`GET /api/v1/import/known`, Il Conto's ADR-1283, ADR-1329): asked
       * with the connection's import token for the `kinds` it declares, its
       * institutions' domains as the stores. Ids only, the person's own.
       */
      known(manifest, kinds) {
        const query = new URLSearchParams({
          adapter: manifest.id,
          kinds: kinds.join(','),
          stores: manifest.institutions.map((i) => i.domain).join(','),
        });
        return call(`/api/v1/import/known?${query}`, { method: 'GET', headers: { accept: 'application/json' } });
      },
      /**
       * Which of `institutions` ({name, domain, aliases}, as manifests name
       * them) the person has accounts with in their Il Conto, and the last
       * day it has of each (`GET /api/v1/import/institutions`, Il Conto's
       * ADR-1352): `[{domain, last_day}]`, a domain and a day only. Asked 64
       * at a time, each by its domain and the names its imports write, its
       * own and its aliases (a name with a comma by its domain alone), in
       * `countries` (the adapter's), so a bare name finds no other
       * country's institution of that name. An Il Conto without the route
       * refuses it (404), as any other failure: the caller does without.
       */
      async institutions(institutions, countries = []) {
        const asked = [];
        for (const i of institutions) {
          const names = [i.name, ...(i.aliases || [])].filter((n) => !n.includes(','));
          asked.push(...(names.length === 0 ? [i.domain] : names.map((n) => `${i.domain}=${n}`)));
        }
        const found = [];
        for (let at = 0; at < asked.length; at += MAX_INSTITUTIONS) {
          const query = new URLSearchParams({ institutions: asked.slice(at, at + MAX_INSTITUTIONS).join(',') });
          if (countries.length > 0) query.set('countries', countries.join(','));
          const got = await call(`/api/v1/import/institutions?${query}`, { method: 'GET', headers: { accept: 'application/json' } });
          if (Array.isArray(got)) found.push(...got);
        }
        return found;
      },
      /**
       * The adapters that brought the person's data, and those they stopped
       * suggesting (`GET /api/v1/import/adapters`, Il Conto's ADR-1353):
       * `{used: [{adapter_id, adapter_version, package_sha256, last_used}],
       * stopped: [{adapter_id, stopped_at}]}`, or null from an Il Conto
       * without the route (an older one, 404) or one that refuses it.
       */
      async adapters() {
        const got = await call('/api/v1/import/adapters', { method: 'GET', headers: { accept: 'application/json' } }, true);
        return got !== null && Array.isArray(got.used) && Array.isArray(got.stopped) ? got : null;
      },
      /** Adapter `adapter_id` (at `adapter_version`, package `package_sha256`) brought the person's data today. */
      adapterUsed: (body) => call('/api/v1/import/adapters/used', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      /** "Stop suggesting this": adapter `id` is no longer suggested to the person. */
      stopSuggesting: (id) => call(`/api/v1/import/adapters/stopped/${encodeURIComponent(id)}`, { method: 'PUT', headers: {} }),
      /** The way back ("Suggest again", the Undo): adapter `id` is suggested again (one no longer stopped, 404, already is). */
      async suggestAgain(id) {
        const got = await call(`/api/v1/import/adapters/stopped/${encodeURIComponent(id)}`, { method: 'DELETE', headers: {} }, true);
        if (got !== null && got.refused && got.refused.status !== 404) throw new ServerError('failed', said(got.refused.status, got.refused.body));
      },
      /** A build or repair of an adapter (ADR-1135 decision 4): its id, engine, confirmation and steps left. */
      buildStart: (body) => build('/api/v1/adapter-builds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      /** One step of build `id`: the masked shape sent, the model's answer. */
      buildStep: (id, body) => build(`/api/v1/adapter-builds/${encodeURIComponent(id)}/steps`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      /** Build `id` ended. */
      buildEnd: (id) => build(`/api/v1/adapter-builds/${encodeURIComponent(id)}`, { method: 'DELETE', headers: {} }),
      network: (id, report) => call(`/api/v1/source-runs/${encodeURIComponent(id)}/network`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) }),
    };
  }

  return { CLIENT_ID, SCOPE, BUILD_SCOPE, SEND_MS, IMPORT_MS, BUILD_MS, BUILD_OUTCOMES, BUILD_WORDS, outcomeOf, DEVICE_GRANT, KEY, PENDING, INSTALLATION, EARLY_MS, ServerError, baseUrl, originPattern, said, installationName, createServer };
});
