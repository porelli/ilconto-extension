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
//   this computer (127.0.0.1, localhost, [::1]); the extension asks the
//   browser for that origin only, sends no cookie there, follows no
//   redirect, and opens only that origin's verification page;
// - what a run read goes to the import API: records and balances as review
//   batches with the adapter's provenance (ADR-0991), grants to the grants
//   import, receipts as `ilconto.receipts` files, each with the adapter's
//   provenance and the run's network report (ADR-1037), once: a field of a
//   batch or the grants, a receipts file's after it, with its source run (a
//   refusal names the field at fault, so a refused report is told apart);
// - several browsers link to one Il Conto, each its own grant (2026-11-28):
//   every connect sends `installation_id`, a random id this installation
//   makes once (crypto.randomUUID) and keeps in its local storage
//   (`ilconto.installation`, kept through a disconnect or a sign-out), so
//   linking the same browser again replaces its own grant there and no other;
//   and `installation_name`, "<browser> on <OS>" (such as "Firefox on macOS"),
//   the name Il Conto lists it under: the browser's and the system's names
//   only, no version, host name or user agent.
// The tokens are kept in the extension's local storage; "Disconnect"
// revokes the refresh token and forgets both. While an adapter runs, the
// guard blocks every request of the extension's outside a tab, these too: a
// connect is refused, saying so, and a sign-in waiting for approval isn't
// asked about until the run ends (it stays pending).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoServer = api;
})(globalThis, () => {
  'use strict';

  const CLIENT_ID = 'ilconto-extension';
  const SCOPE = 'import:write';
  const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
  /** Where the connection is kept: the instance, its tokens. */
  const KEY = 'ilconto.server';
  /** The sign-in waiting for the person's approval (its device code), for this browser session. */
  const PENDING = 'ilconto.server.pending';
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

  /** An error of the connection's, with a stable code, and the input field Il Conto named, if any. */
  class ServerError extends Error {
    constructor(code, message, field = null) {
      super(message);
      this.name = 'ServerError';
      this.code = code;
      this.field = field;
    }
  }

  /**
   * The instance the person typed, as its base URL (no trailing slash): https,
   * or http on this computer; no user, query or fragment.
   */
  function baseUrl(input) {
    let url;
    try {
      url = new URL(String(input).trim());
    } catch {
      throw new ServerError('url_invalid', "that isn't an address: type your Il Conto's, such as https://money.example.com");
    }
    const loopback = LOOPBACK.has(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
      throw new ServerError('url_invalid', 'Il Conto must be on https (or http on this computer)');
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new ServerError('url_invalid', 'type only the address of your Il Conto, without a query or a sign-in');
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
    return message ? `Il Conto answered ${status}: ${message}` : `Il Conto answered ${status}`;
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

    /** A request to the instance: no cookie, no redirect, a timeout. */
    async function send(url, init) {
      let response;
      try {
        response = await env.fetch(url, { ...init, credentials: 'omit', redirect: 'error', cache: 'no-store' });
      } catch (error) {
        throw new ServerError('unreachable', `Il Conto at ${new URL(url).origin} didn't answer (${error.message})`);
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
        throw new ServerError('permission_missing', `the extension may not reach ${new URL(base).origin}: allow it when you connect`);
      }
    }

    async function keepTokens(base, tokens, previous) {
      const value = {
        url: base,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token || previous,
        expires_at: env.now() + Number(tokens.expires_in || 3600) * 1000,
        scope: tokens.scope || SCOPE,
        connected_at: new Date(env.now()).toISOString(),
      };
      await env.local.set({ [KEY]: value });
      return value;
    }

    /** A fresh access token: the kept one, else refreshed (the refresh token rotates). */
    async function token(force) {
      const connection = await kept();
      if (connection === null) throw new ServerError('not_connected', 'connect the extension to your Il Conto first');
      if (!force && connection.expires_at - EARLY_MS > env.now()) return connection;
      await allowed(connection.url);
      const response = await send(`${connection.url}/oauth/token`, form({ grant_type: 'refresh_token', refresh_token: connection.refresh_token, client_id: CLIENT_ID }));
      const body = await json(response);
      if (!response.ok) {
        // Revoked, expired or rotated elsewhere: sign in again.
        if (response.status === 400 || response.status === 401) {
          await env.local.remove(KEY);
          throw new ServerError('signed_out', 'your Il Conto signed the extension out: connect it again');
        }
        throw new ServerError('failed', said(response.status, body));
      }
      return keepTokens(connection.url, body, connection.refresh_token);
    }

    /** `method path` with the access token, refreshed once if Il Conto says it is no longer good. */
    async function call(path, init) {
      let connection = await token(false);
      await allowed(connection.url);
      const attempt = (c) => send(`${c.url}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${c.access_token}` } });
      let response = await attempt(connection);
      if (response.status === 401) {
        connection = await token(true);
        response = await attempt(connection);
      }
      const body = await json(response);
      if (response.ok) return body;
      if (response.status === 401) {
        await env.local.remove(KEY);
        throw new ServerError('signed_out', 'your Il Conto signed the extension out: connect it again');
      }
      if (response.status === 403 && body && body.code === 'unreviewed_source') {
        throw new ServerError('unreviewed_source', 'your Il Conto refuses data from adapters nobody reviewed (Admin › Imports)');
      }
      throw new ServerError((body && body.code) || 'failed', said(response.status, body), (body && typeof body.field === 'string') ? body.field : null);
    }

    const postJson = (path, value) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

    return {
      /** What the export page shows: the instance, and a sign-in waiting for approval. */
      async state() {
        const connection = await kept();
        const pending = (await env.session.get(PENDING))[PENDING] || null;
        return {
          connected: connection !== null,
          url: connection === null ? (pending && pending.url) || null : connection.url,
          connected_at: connection === null ? null : connection.connected_at,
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
      async connect(input) {
        const base = baseUrl(input);
        if (env.busy()) throw new ServerError('busy', 'an adapter is running, and the extension reaches nothing else meanwhile: connect once it ends');
        await allowed(base);
        const installation = { installation_id: await installationId(), installation_name: await name() };
        const response = await send(`${base}/oauth/device_authorization`, form({ client_id: CLIENT_ID, scope: SCOPE, ...installation }));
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
          if (at !== origin) throw new ServerError('failed', `Il Conto named a page off ${origin} to approve the extension at`);
        }
        const pending = {
          url: base,
          device_code: body.device_code,
          user_code: body.user_code,
          verification_uri: body.verification_uri,
          verification_uri_complete: body.verification_uri_complete,
          interval: Number(body.interval || 5),
          expires_at: env.now() + Number(body.expires_in || 600) * 1000,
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
        if (pending === null) throw new ServerError('not_connecting', 'start connecting first');
        if (pending.expires_at <= env.now()) {
          await env.session.remove(PENDING);
          throw new ServerError('expired', 'the code expired before it was approved: connect again');
        }
        // Asked again once the run ends.
        if (env.busy()) return { status: 'pending', interval: pending.interval };
        await allowed(pending.url);
        const response = await send(`${pending.url}/oauth/token`, form({ grant_type: DEVICE_GRANT, device_code: pending.device_code, client_id: CLIENT_ID }));
        const body = await json(response);
        if (response.ok) {
          await keepTokens(pending.url, body, null);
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
        if (error === 'access_denied') throw new ServerError('access_denied', 'the extension was refused on your Il Conto');
        if (error === 'expired_token') throw new ServerError('expired', 'the code expired before it was approved: connect again');
        throw new ServerError('failed', said(response.status, body));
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
      /** The import API's grants: `{rows}`, with the adapter's provenance, run source, records' run and network report. */
      grants: (body) => postJson('/api/v1/import/grants', body),
      /**
       * An `ilconto.receipts` file, as it is; `from` its query (the run
       * source, the adapter's provenance, the records' run it came with).
       */
      receipts(text, from = {}) {
        const query = new URLSearchParams(Object.entries(from).filter(([, v]) => v !== undefined && v !== null)).toString();
        return call(`/api/v1/import/receipts${query ? `?${query}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: text });
      },
      /**
       * A run's network report (ADR-1037), kept with its source run `id`:
       * for a run whose outputs went as a receipts file, which has no room
       * for one (Il Conto's ADR-1031).
       */
      network: (id, report) => call(`/api/v1/source-runs/${encodeURIComponent(id)}/network`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) }),
    };
  }

  return { CLIENT_ID, SCOPE, DEVICE_GRANT, KEY, PENDING, INSTALLATION, EARLY_MS, ServerError, baseUrl, originPattern, said, installationName, createServer };
});
