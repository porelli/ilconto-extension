// Background script — message relay + side panel opener
// SPDX-License-Identifier: AGPL-3.0-or-later
// Works as MV3 service worker (Chrome) or MV2 background page (Firefox)
'use strict';

// ============================================================
// pdf.js setup (loaded via manifest background scripts)
// Used by the content scripts' parse-pdf below (CTFS, TD, BMO, CommBank),
// which avoids Firefox Xray wrapper issues in content script context, and by
// adapters' ctx.pdf.read (runner/runs.js); both through runner/pdf.js.
// ============================================================
// Chrome MV3 service worker: manifest can't list background scripts, so load
// pdf.js here. Loading the worker script too sets globalThis.pdfjsWorker, which
// pdf.js uses as an in-thread "fake worker" (service workers can't spawn Workers).
if (typeof pdfjsLib === 'undefined' && typeof importScripts === 'function') {
  try {
    importScripts('/lib/pdf.min.js', '/lib/pdf.worker.min.js');
  } catch (e) {
    console.error('[BankExtract] Failed to load pdf.js in service worker:', e);
  }
}
if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdf.worker.min.js');
}

// The adapter runner (ADR-1002): Il Conto's runtime and the runner's scripts.
// Firefox's background page lists them in its manifest; Chrome's service
// worker loads them here.
if (typeof IlContoAdapterRuntime === 'undefined' && typeof importScripts === 'function') {
  importScripts(
    '/vendor/ilconto/adapter-runtime.js',
    '/vendor/ilconto/recipe-adapter.js',
    '/vendor/libs/libs.js',
    '/runner/guard.js',
    '/runner/activity.js',
    '/runner/privacy.js',
    '/runner/pause.js',
    '/runner/injection.js',
    '/runner/capture.js',
    '/runner/community.js',
    '/runner/minisign.js',
    '/runner/catalogue.js',
    '/runner/pdf.js',
    '/runner/runs.js',
    '/vendor/ilconto/source-pages.js',
    '/runner/ilconto.js',
    '/runner/export-all.js',
    '/runner/rdap.js',
    '/runner/background.js',
  );
}

// The toolbar button opens the popup (runner/popup.html): the panel, and
// pausing the extension on a site or everywhere (ADR-1002).

// Where the person paused the extension, nothing here reads a page's
// requests (runner/pause.js): each capture below runs only for requests of
// sites that aren't paused.
const unlessPaused = (fn) => (details) => {
  const runner = globalThis.IlContoRunner;
  if (runner) runner.env.whenNotPaused(details, () => fn(details));
  else fn(details);
};

// ============================================================
// Auth token interception via webRequest
// Captures Bearer tokens from the page's own API calls so the
// content script can reuse them (WS no longer stores tokens in localStorage).
// ============================================================

const interceptedAuth = {}; // tabId -> { token, identityId, timestamp }

const BANK_URLS = [
  'https://my.wealthsimple.com/*',
  'https://easyweb.td.com/*',
  'https://www1.bmo.com/*',
  'https://secure.tangerine.ca/*',
  'https://www.tangerine.ca/*',
  'https://www.ctfs.com/*',
];

// BMO: the /api/cdb/ endpoints need the app's in-memory DPoP access token
// plus session headers computed by BMO's scripts (device fingerprint, MFA
// device token, session IDs). Record them from the app's own requests; the
// content script signs a fresh DPoP proof per request with the page's key.
// Kept in storage.session when available so it survives MV3 worker restarts.
const BMO_SKIP_HEADERS = /^(dpop|x-request-id|x-original-request-time|content-type|content-length|accept|accept-language|accept-encoding|user-agent|referer|origin|cookie|host|connection|sec-.*|priority)$/i;
const bmoAuth = {}; // tabId -> { headers, at }

if (chrome.webRequest && chrome.webRequest.onSendHeaders) {
  const isMv3 = chrome.runtime.getManifest().manifest_version >= 3;
  chrome.webRequest.onSendHeaders.addListener(
    unlessPaused((details) => {
      if (details.tabId < 0 || !details.requestHeaders) return;
      const auth = details.requestHeaders.find(h => h.name.toLowerCase() === 'authorization');
      if (!auth || !/^dpop\s/i.test(auth.value || '')) return; // only the app's authenticated calls
      const headers = {};
      for (const h of details.requestHeaders) {
        if (!BMO_SKIP_HEADERS.test(h.name)) headers[h.name] = h.value;
      }
      const entry = { headers, at: Date.now() };
      bmoAuth[details.tabId] = entry;
      if (chrome.storage && chrome.storage.session) {
        chrome.storage.session.set({ ['bmoAuth_' + details.tabId]: entry }).catch(() => {});
      }
    }),
    { urls: ['https://www1.bmo.com/api/cdb/*'] },
    isMv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders']
  );
}

// AustralianSuper: the portal calls apis-v5.australiansuper.com with a Bearer
// token and API key that live only in the app's memory. Keep the headers of
// its own requests (per tab, never logged) for the content script.
const AUS_KEEP_HEADERS = /^(authorization|x-api-key|x-correlation-app)$/i;
const ausAuth = {}; // tabId -> { headers, at }

if (chrome.webRequest && chrome.webRequest.onSendHeaders) {
  const isMv3 = chrome.runtime.getManifest().manifest_version >= 3;
  chrome.webRequest.onSendHeaders.addListener(
    unlessPaused((details) => {
      if (details.tabId < 0 || !details.requestHeaders) return;
      const auth = details.requestHeaders.find(h => h.name.toLowerCase() === 'authorization');
      if (!auth || !/^bearer\s/i.test(auth.value || '')) return;
      const headers = {};
      for (const h of details.requestHeaders) if (AUS_KEEP_HEADERS.test(h.name)) headers[h.name] = h.value;
      const entry = { headers, at: Date.now() };
      ausAuth[details.tabId] = entry;
      if (chrome.storage && chrome.storage.session) {
        chrome.storage.session.set({ ['ausAuth_' + details.tabId]: entry }).catch(() => {});
      }
    }),
    { urls: ['https://apis-v5.australiansuper.com/*'] },
    isMv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders']
  );
}

// Loblaw (PC Express): the app calls api.pcexpress.ca with a bearer token
// plus banner/tenant/API-key headers; keep those (never cookies).
const LOBLAW_KEEP_HEADERS = /^(authorization|x-apikey|site-banner|business-user-agent|x-application-type|x-loblaw-tenant-id|accept-language)$/i;
const loblawAuth = {}; // tabId -> { headers, at }

if (chrome.webRequest && chrome.webRequest.onSendHeaders) {
  const isMv3 = chrome.runtime.getManifest().manifest_version >= 3;
  chrome.webRequest.onSendHeaders.addListener(
    unlessPaused((details) => {
      if (details.tabId < 0 || !details.requestHeaders) return;
      const auth = details.requestHeaders.find(h => h.name.toLowerCase() === 'authorization');
      if (!auth || !/^bearer\s/i.test(auth.value || '')) return;
      const headers = {};
      for (const h of details.requestHeaders) if (LOBLAW_KEEP_HEADERS.test(h.name)) headers[h.name] = h.value;
      const entry = { headers, at: Date.now() };
      loblawAuth[details.tabId] = entry;
      if (chrome.storage && chrome.storage.session) chrome.storage.session.set({ ['loblawAuth_' + details.tabId]: entry }).catch(() => {});
    }),
    { urls: ['https://api.pcexpress.ca/*'] },
    isMv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders']
  );
}

// Morgan Stanley at Work: GraphQL, sw-ptpapi and the REST API each use their
// own token; keep the auth headers of the app's own requests per kind.
const MS_KEEP_HEADERS = /^(authorization|employeeid|rsafootprint|accept-language)$/i;
const msAuth = {}; // tabId -> { graphql, sw, rest, at }

if (chrome.webRequest && chrome.webRequest.onSendHeaders) {
  const isMv3 = chrome.runtime.getManifest().manifest_version >= 3;
  chrome.webRequest.onSendHeaders.addListener(
    unlessPaused((details) => {
      if (details.tabId < 0 || !details.requestHeaders) return;
      const path = new URL(details.url).pathname;
      const kind = path === '/graphql' ? 'graphql' : path.startsWith('/sw-ptpapi/') ? 'sw' : path.startsWith('/rest/participant/') ? 'rest' : null;
      if (!kind) return;
      const headers = {};
      for (const h of details.requestHeaders) if (MS_KEEP_HEADERS.test(h.name)) headers[h.name] = h.value;
      if (!headers.Authorization && !headers.authorization) return;
      const entry = { ...(msAuth[details.tabId] || {}), [kind]: headers, at: Date.now() };
      msAuth[details.tabId] = entry;
      if (chrome.storage && chrome.storage.session) chrome.storage.session.set({ ['msAuth_' + details.tabId]: entry }).catch(() => {});
    }),
    { urls: ['https://atwork.morganstanley.com/graphql', 'https://atwork.morganstanley.com/sw-ptpapi/*', 'https://atwork.morganstanley.com/rest/participant/*'] },
    isMv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders']
  );
}

// Wealthsimple: the app's Bearer token and identity, read (never changed)
// from its own requests, for its content script.
if (chrome.webRequest && chrome.webRequest.onSendHeaders) {
  chrome.webRequest.onSendHeaders.addListener(
    unlessPaused((details) => {
      if (!details.requestHeaders || details.tabId < 0) return;
      let token = null;
      let identityId = null;
      for (const header of details.requestHeaders) {
        const name = header.name.toLowerCase();
        if (name === 'authorization' && header.value.startsWith('Bearer ')) token = header.value.substring(7);
        if (name === 'x-ws-identity-id') identityId = header.value;
      }
      if (token) {
        interceptedAuth[details.tabId] = {
          token,
          identityId: identityId || (interceptedAuth[details.tabId] && interceptedAuth[details.tabId].identityId) || null,
          timestamp: Date.now(),
        };
      }
    }),
    { urls: BANK_URLS },
    chrome.runtime.getManifest().manifest_version >= 3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders']
  );
}

// Clean up stale entries when tabs close
if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    delete interceptedAuth[tabId];
    delete bmoAuth[tabId];
    delete ausAuth[tabId];
    delete msAuth[tabId];
    delete loblawAuth[tabId];
    if (chrome.storage && chrome.storage.session) chrome.storage.session.remove('loblawAuth_' + tabId).catch(() => {});
    if (chrome.storage && chrome.storage.session) chrome.storage.session.remove('msAuth_' + tabId).catch(() => {});
    if (chrome.storage && chrome.storage.session) chrome.storage.session.remove('ausAuth_' + tabId).catch(() => {});
    if (chrome.storage && chrome.storage.session) chrome.storage.session.remove('bmoAuth_' + tabId).catch(() => {});
  });
}

// One-shot message relay: side panel → content script → response
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Morgan Stanley content script asking for the app's captured headers
  if (message.action === 'get-ms-auth' && sender.tab) {
    const tabId = sender.tab.id;
    if (msAuth[tabId]) { sendResponse(msAuth[tabId]); return; }
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.get('msAuth_' + tabId).then(v => sendResponse(v['msAuth_' + tabId] || null)).catch(() => sendResponse(null));
      return true;
    }
    sendResponse(null);
    return;
  }

  // Loblaw content script asking for the app's captured API headers
  if (message.action === 'get-loblaw-auth' && sender.tab) {
    const tabId = sender.tab.id;
    if (loblawAuth[tabId]) { sendResponse(loblawAuth[tabId]); return; }
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.get('loblawAuth_' + tabId).then(v => sendResponse(v['loblawAuth_' + tabId] || null)).catch(() => sendResponse(null));
      return true;
    }
    sendResponse(null);
    return;
  }

  // AustralianSuper content script asking for the app's captured API headers
  if (message.action === 'get-aus-auth' && sender.tab) {
    const tabId = sender.tab.id;
    if (ausAuth[tabId]) { sendResponse(ausAuth[tabId]); return; }
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.get('ausAuth_' + tabId)
        .then(v => sendResponse(v['ausAuth_' + tabId] || null))
        .catch(() => sendResponse(null));
      return true; // async
    }
    sendResponse(null);
    return;
  }

  // BMO content script asking for the app's captured session headers
  if (message.action === 'get-bmo-auth' && sender.tab) {
    const tabId = sender.tab.id;
    if (bmoAuth[tabId]) { sendResponse(bmoAuth[tabId]); return; }
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.get('bmoAuth_' + tabId)
        .then(v => sendResponse(v['bmoAuth_' + tabId] || null))
        .catch(() => sendResponse(null));
      return true; // async
    }
    sendResponse(null);
    return;
  }

  // Content script asking for intercepted auth token
  if (message.action === 'get-intercepted-auth' && sender.tab) {
    const auth = interceptedAuth[sender.tab.id];
    sendResponse(auth || null);
    return;
  }

  // PDF text extraction: content script sends base64 PDF data,
  // background parses it with pdf.js (avoids Firefox Xray wrapper issues).
  // The parsing is runner/pdf.js's, which adapters' ctx.pdf.read shares.
  if (message.action === 'parse-pdf') {
    (async () => {
      try {
        if (typeof pdfjsLib === 'undefined' || typeof IlContoPdf === 'undefined') {
          sendResponse({ error: 'pdf.js not loaded in background' });
          return;
        }
        const bytes = Uint8Array.from(atob(message.base64Data), (c) => c.charCodeAt(0));
        sendResponse(await IlContoPdf.parseLegacy(pdfjsLib, bytes, message.layout));
      } catch (e) {
        sendResponse({ error: e.message });
      }
    })();
    return true; // async
  }

  if (message.target === 'background') {
    // Messages intended for background relay to a content script: the tab
    // given in message.tabId (e.g. the tab an export ran on), else the active tab
    const tabIdP = typeof message.tabId === 'number' ? Promise.resolve(message.tabId) : getActiveTabId();
    tabIdP.then((tabId) => {
      if (!tabId) {
        sendResponse({ error: 'No active tab found' });
        return;
      }
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (chrome.runtime.lastError) {
          sendResponse({ error: chrome.runtime.lastError.message });
        } else {
          sendResponse(response || {});
        }
      });
    });
    return true; // async response
  }
});

// Port-based streaming relay: side panel ↔ content script
chrome.runtime.onConnect.addListener((panelPort) => {
  if (panelPort.name === 'fetch-transactions') {
    // Listen right away: the panel posts 'start' immediately after connecting,
    // and port messages that arrive before a listener exists are dropped.
    // Queue them until the content-script port is ready.
    let contentPort = null;
    let panelClosed = false;
    const pending = [];
    panelPort.onMessage.addListener((msg) => {
      if (!contentPort) { pending.push(msg); return; }
      try { contentPort.postMessage(msg); } catch (e) { /* port closed */ }
    });
    panelPort.onDisconnect.addListener(() => {
      panelClosed = true;
      if (contentPort) {
        try { contentPort.disconnect(); } catch (e) { /* already closed */ }
      }
    });

    getActiveTabId().then((tabId) => {
      if (panelClosed) return;
      if (!tabId) {
        panelPort.postMessage({ type: 'error', message: 'No active tab found' });
        panelPort.disconnect();
        return;
      }

      contentPort = chrome.tabs.connect(tabId, { name: 'fetch-transactions' });
      // The panel sends this export's CSV download to the same tab
      try { panelPort.postMessage({ type: 'tab', tabId }); } catch (e) { /* port closed */ }

      // Relay content → panel
      contentPort.onMessage.addListener((msg) => {
        try { panelPort.postMessage(msg); } catch (e) { /* port closed */ }
      });

      // Flush panel → content messages that arrived while looking up the tab
      for (const msg of pending.splice(0)) {
        try { contentPort.postMessage(msg); } catch (e) { /* port closed */ }
      }

      contentPort.onDisconnect.addListener(() => {
        try {
          panelPort.postMessage({ type: 'error', message: 'Content script disconnected' });
          panelPort.disconnect();
        } catch (e) { /* already closed */ }
      });
    });
  }
});

function getActiveTabId() {
  // Use browser.tabs.query (returns Promise in Firefox) with chrome fallback
  if (typeof browser !== 'undefined' && browser.tabs) {
    return browser.tabs.query({ active: true, currentWindow: true })
      .then(tabs => tabs[0]?.id || null);
  }
  // Chrome MV3: chrome.tabs.query returns a Promise
  // Firefox chrome compat: callback style, wrap in Promise
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(tabs?.[0]?.id || null);
    });
  });
}
