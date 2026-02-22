// Background script — message relay + side panel opener
// Works as MV3 service worker (Chrome) or MV2 background page (Firefox)
'use strict';

// ============================================================
// pdf.js setup (loaded via manifest background scripts)
// Used by CTFS content script to parse statement PDFs without
// hitting Firefox Xray wrapper issues in content script context.
// ============================================================
if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdf.worker.min.js');
}

// Chrome MV3: open side panel on action click
if (chrome.sidePanel) {
  chrome.action.onClicked.addListener(async (tab) => {
    await chrome.sidePanel.open({ tabId: tab.id });
  });
} else if (chrome.browserAction) {
  // Firefox MV2: toggle sidebar on browser action click
  chrome.browserAction.onClicked.addListener(() => {
    chrome.sidebarAction.toggle();
  });
}

// ============================================================
// Auth token interception via webRequest
// Captures Bearer tokens from the page's own API calls so the
// content script can reuse them (WS no longer stores tokens in localStorage).
// ============================================================

const interceptedAuth = {}; // tabId -> { token, identityId, timestamp }

// Pending cookies to inject via webRequest (fetch strips the Cookie header)
const pendingCookies = {}; // requestId or url -> cookie string

const BANK_URLS = [
  'https://my.wealthsimple.com/*',
  'https://easyweb.td.com/*',
  'https://www1.bmo.com/*',
  'https://secure.tangerine.ca/*',
  'https://www.tangerine.ca/*',
  'https://www.ctfs.com/*',
];

if (chrome.webRequest && chrome.webRequest.onBeforeSendHeaders) {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (!details.requestHeaders) return;

      // 1) Capture Bearer tokens from the page's own requests
      let token = null;
      let identityId = null;
      for (const header of details.requestHeaders) {
        const name = header.name.toLowerCase();
        if (name === 'authorization' && header.value.startsWith('Bearer ')) {
          token = header.value.substring(7);
        }
        if (name === 'x-ws-identity-id') {
          identityId = header.value;
        }
      }
      if (token && details.tabId >= 0) {
        interceptedAuth[details.tabId] = {
          token,
          identityId: identityId || (interceptedAuth[details.tabId] && interceptedAuth[details.tabId].identityId) || null,
          timestamp: Date.now(),
        };
      }

      // 2) Inject cookies for proxy-fetch requests (fetch strips Cookie header)
      //    and fix Origin header for extension-originated requests.
      const targetOrigin = new URL(details.url).origin;
      let modified = false;

      // Fix Origin header — only for extension-originated requests (moz-extension://)
      // Do NOT rewrite Origin on the page's own legitimate cross-origin requests
      for (const header of details.requestHeaders) {
        const name = header.name.toLowerCase();
        if (name === 'origin' && header.value.startsWith('moz-extension://')) {
          header.value = targetOrigin;
          modified = true;
        }
      }

      // Inject pending cookies if we have them for this URL's origin
      const cookieStr = pendingCookies[targetOrigin];
      if (cookieStr) {
        // Replace or add Cookie header
        let hasCookie = false;
        for (const header of details.requestHeaders) {
          if (header.name.toLowerCase() === 'cookie') {
            header.value = cookieStr;
            hasCookie = true;
            modified = true;
          }
        }
        if (!hasCookie) {
          details.requestHeaders.push({ name: 'Cookie', value: cookieStr });
          modified = true;
        }
      }

      if (modified) {
        return { requestHeaders: details.requestHeaders };
      }
    },
    { urls: BANK_URLS },
    ['blocking', 'requestHeaders']
  );
}

// Clean up stale entries when tabs close
if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    delete interceptedAuth[tabId];
  });
}

// One-shot message relay: side panel → content script → response
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Content script asking for intercepted auth token
  if (message.action === 'get-intercepted-auth' && sender.tab) {
    const auth = interceptedAuth[sender.tab.id];
    sendResponse(auth || null);
    return;
  }

  // Proxy fetch: content script requests routed through background.
  // Explicitly reads cookies via the cookies API and attaches them,
  // because neither content script nor background fetch automatically
  // includes the page's cookies for cross-origin requests.
  if (message.action === 'proxy-fetch') {
    (async () => {
      try {
        const url = message.url;
        const origin = new URL(url).origin;

        // Read cookies and store for webRequest to inject
        const getCookies = chrome.cookies.getAll
          ? (u) => new Promise(r => chrome.cookies.getAll({ url: u }, r))
          : (u) => browser.cookies.getAll({ url: u });
        const cookies = await getCookies(url);
        if (cookies && cookies.length > 0) {
          pendingCookies[origin] = cookies.map(c => c.name + '=' + c.value).join('; ');
        }

        const resp = await fetch(url, {
          method: message.options.method || 'GET',
          headers: message.options.headers || {},
          body: message.options.body || undefined,
          credentials: 'include',
        });
        const body = await resp.text();

        // Clean up (keep cookies available for subsequent requests)
        // delete pendingCookies[origin];

        sendResponse({ ok: resp.ok, status: resp.status, body });
      } catch (e) {
        sendResponse({ ok: false, status: 0, body: '', error: e.message });
      }
    })();
    return true; // async
  }

  // PDF text extraction: content script sends base64 PDF data,
  // background parses it with pdf.js (avoids Firefox Xray wrapper issues).
  if (message.action === 'parse-pdf') {
    (async () => {
      try {
        if (typeof pdfjsLib === 'undefined') {
          sendResponse({ error: 'pdf.js not loaded in background' });
          return;
        }

        const binaryStr = atob(message.base64Data);
        const bytes = new Uint8Array(binaryStr.length);
        for (let i = 0; i < binaryStr.length; i++) {
          bytes[i] = binaryStr.charCodeAt(i);
        }

        const pdf = await pdfjsLib.getDocument({
          data: bytes,
          disableAutoFetch: true,
          disableStream: true,
        }).promise;
        const lines = [];

        for (let p = 1; p <= pdf.numPages; p++) {
          const page = await pdf.getPage(p);
          const content = await page.getTextContent();

          let currentY = null;
          let currentLine = '';

          for (const item of content.items) {
            if (!item.str && item.str !== '') continue;
            const y = Math.round(item.transform[5]);

            if (currentY === null) {
              currentY = y;
              currentLine = item.str;
            } else if (Math.abs(y - currentY) < 3) {
              if (currentLine && !currentLine.endsWith(' ') && item.str && !item.str.startsWith(' ')) {
                currentLine += ' ';
              }
              currentLine += item.str;
            } else {
              lines.push(currentLine);
              currentY = y;
              currentLine = item.str;
            }
          }
          if (currentLine) lines.push(currentLine);
        }

        sendResponse({ text: lines.join('\n') });
      } catch (e) {
        sendResponse({ error: e.message });
      }
    })();
    return true; // async
  }

  if (message.target === 'background') {
    // Messages intended for background relay to active tab's content script
    getActiveTabId().then((tabId) => {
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
    getActiveTabId().then((tabId) => {
      if (!tabId) {
        panelPort.postMessage({ type: 'error', message: 'No active tab found' });
        panelPort.disconnect();
        return;
      }

      const contentPort = chrome.tabs.connect(tabId, { name: 'fetch-transactions' });

      // Relay panel → content
      panelPort.onMessage.addListener((msg) => {
        try { contentPort.postMessage(msg); } catch (e) { /* port closed */ }
      });

      // Relay content → panel
      contentPort.onMessage.addListener((msg) => {
        try { panelPort.postMessage(msg); } catch (e) { /* port closed */ }
      });

      // Handle disconnects
      panelPort.onDisconnect.addListener(() => {
        try { contentPort.disconnect(); } catch (e) { /* already closed */ }
      });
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
