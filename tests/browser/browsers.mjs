// SPDX-License-Identifier: AGPL-3.0-or-later
// The two browsers the extension's browser tests run in, behind one small
// interface: Chromium (Playwright's build, loading the unpacked Chrome build)
// and Firefox (the system's, over WebDriver BiDi, with the Firefox build
// installed as a temporary add-on). Both go through the synthetic sites'
// proxy (tests/browser/sites.mjs) and accept its certificate, in UTC.
//
//   const browser = await launch('chromium' | 'firefox', { extension, proxyPort });
//   const tab = await browser.open('https://bank.example/accounts');
//   await browser.evaluate(tab, 'document.title');   // the page's own world
//   await browser.send({ ilcontoTest: 'run', ... }); // the test driver
//   await browser.click(tab, '#id');               // a person's click (trusted input)
//   await browser.front(tab);                      // the tab brought to the front, focused
//   await browser.press(tab, 'Tab');               // a person's key (trusted input)
//   await browser.viewport(tab, 340, 600);         // the page's viewport, in CSS pixels
//   await browser.screenshot(tab, 'file.png');     // the whole page, as a PNG (the usability harness's evidence)
//   await browser.find('adapter-details.html?id=');  // a tab the extension opened, by part of its URL, or null
//   await browser.restartBackground();             // Chrome's worker stopped, Firefox's page loaded again
//   await browser.close();
//   await loadError('chromium' | 'firefox', dir);   // why a fresh profile won't load `dir` as an extension, or null

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BOUND_MS, eventually, settled } from './harness.mjs';

const DRIVER = 'https://driver.example/';

/** The driver's page script: `send(message)` to the extension, answered. */
const SEND = `window.__send = (message) => new Promise((resolve) => {
  const n = Math.random();
  const answered = (event) => {
    if (!event.data || event.data.fromExtension !== true || event.data.n !== n) return;
    window.removeEventListener('message', answered);
    resolve(event.data.answer);
  };
  window.addEventListener('message', answered);
  window.postMessage({ toExtension: true, n, message }, window.location.origin);
});`;

/**
 * Waits for an extension page's own start, for one that keeps it as
 * `IlContoPageStarted` (the side panel's: the tab it follows first): a
 * test that drives the page before then has its doing replaced by the
 * start's. `evaluate(expression)` evaluates in the page.
 */
const started = (evaluate, file) => eventually(() => evaluate('Promise.resolve(globalThis.IlContoPageStarted).then(() => true)'), `${file} never finished starting`);

/**
 * The id Chromium gives the unpacked extension in `dir` (its manifest has no
 * `key`): the first 32 hex digits of the SHA-256 of its absolute path, each
 * digit 0-f written a-p (Chromium's crx_file::id_util::GenerateIdForPath).
 */
export function chromiumId(dir) {
  const hex = crypto.createHash('sha256').update(fs.realpathSync(dir)).digest('hex').slice(0, 32);
  return hex.replace(/./g, (d) => String.fromCharCode(97 + parseInt(d, 16)));
}

/**
 * The background answering the driver's page, waited for up to the startup
 * bound ({@link BOUND_MS}, `ILCONTO_TEST_STARTUP_SECS`): `evaluate(expression)`
 * evaluates in the driver's page. The driver's content script listening
 * first (its mark), then the tabs asked until the background answers: a
 * message starts Chrome's service worker when it isn't running, whatever
 * stopped it or wasn't seen of its start. Waiting for Playwright's
 * "serviceworker" event instead waited for something that happens once, when
 * Playwright attaches to a starting worker, and that nothing in the start
 * makes happen again: CI's runs 52687790608 (30 s) and 52786918488 (120 s)
 * each waited out their whole bound for it, every test of the suite then
 * cancelled.
 */
async function answering(evaluate, name) {
  const listening = await settled(() => evaluate("document.documentElement.dataset.ilcontoDriver === 'listening'"));
  if (!listening) throw new Error(`${name}: the test driver's content script never ran on ${DRIVER} in ${BOUND_MS / 1000} s (ILCONTO_TEST_STARTUP_SECS)`);
  const answered = await settled(async () => {
    const answer = await evaluate((m) => window.__send(m), { ilcontoTest: 'tabs' });
    return answer !== null && typeof answer === 'object' && answer.ok === true;
  });
  if (!answered) throw new Error(`${name}: the extension's background never answered the test driver in ${BOUND_MS / 1000} s (ILCONTO_TEST_STARTUP_SECS)`);
}

/**
 * What Chromium says of the extension `id` in `context` (chrome://extensions'
 * own view: loaded or not, its errors, its worker), for a start that failed.
 */
async function chromiumState(context, id) {
  const page = await context.newPage();
  try {
    await page.goto('chrome://extensions/');
    return await page.evaluate((wanted) => new Promise((resolve) => {
      chrome.developerPrivate.getExtensionsInfo({ includeDisabled: true, includeTerminated: true }, (all) => {
        const it = all.find((e) => e.id === wanted);
        resolve(it ? JSON.stringify({ state: it.state, disableReasons: it.disableReasons, manifestErrors: it.manifestErrors.map((e) => e.message), runtimeErrors: it.runtimeErrors.map((e) => e.message), views: it.views.map((v) => `${v.type} ${v.url}`) }) : `not loaded (loaded: ${all.map((e) => e.id).join(', ') || 'none'})`);
      });
    }), id);
  } catch (e) {
    return `unknown (${e.message})`;
  } finally {
    await page.close().catch(() => {});
  }
}

async function chromium({ extension, proxyPort, locale, args = [] }) {
  const { chromium: browserType } = await import('playwright-core');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-ext-chromium-'));
  const context = await browserType.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    timezoneId: 'UTC',
    ...(locale ? { locale } : {}),
    ignoreHTTPSErrors: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      `--proxy-server=http://127.0.0.1:${proxyPort}`,
      '--ignore-certificate-errors',
      ...args,
    ],
    env: { ...process.env, TZ: 'UTC' },
  });
  const id = chromiumId(extension);
  let driver;
  try {
    driver = await context.newPage();
    await driver.goto(DRIVER);
    await driver.evaluate(SEND);
    await answering((e, arg) => driver.evaluate(e, arg), 'chromium').catch(async (e) => {
      throw new Error(`${e.message}; chromium says of the extension: ${await chromiumState(context, id)}`);
    });
  } catch (e) {
    // A browser that didn't start as asked is ended, not left running: its
    // connection would keep the test file alive after its suite failed, until
    // the bound on a file (CI's run 52687790608: 29 minutes lost).
    await context.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
    throw e;
  }
  return {
    name: 'chromium',
    id,
    context,
    async open(url) {
      const page = await context.newPage();
      await page.goto(url);
      return page;
    },
    navigate: (page, url) => page.goto(url),
    click: (page, selector) => page.click(selector),
    press: (page, key) => page.keyboard.press(key),
    front: (page) => page.bringToFront(),
    viewport: (page, width, height) => page.setViewportSize({ width, height }),
    screenshot: (page, file) => page.screenshot({ path: file, fullPage: true }),
    reload: (page) => page.reload(),
    find: async (part) => context.pages().find((p) => p.url().includes(part)) || null,
    evaluate: (page, expression) => page.evaluate(expression),
    closeTab: (page) => page.close(),
    send: (message) => driver.evaluate((m) => window.__send(m), message),
    /** An extension page in a tab of its own; with `window`, in a window of its own (as the side panel is beside the tabs). */
    async page(file, { window = false } = {}) {
      if (window) {
        const opened = context.waitForEvent('page');
        await driver.evaluate((m) => window.__send(m), { ilcontoTest: 'open-page', path: file, window });
        const page = await opened;
        await page.waitForLoadState('load');
        await started((e) => page.evaluate(e), file);
        return page;
      }
      const page = await context.newPage();
      await page.goto(`chrome-extension://${id}/${file}`);
      await started((e) => page.evaluate(e), file);
      return page;
    },
    /** The service worker stopped, as Chrome stops an idle one: the next event starts it again. */
    async restartBackground() {
      const cdp = await context.newCDPSession(driver);
      await cdp.send('ServiceWorker.enable');
      await cdp.send('ServiceWorker.stopAllWorkers');
      await cdp.detach();
    },
    /** Switches on Allow User Scripts on the extension's details page, as a person does. */
    async allowUserScripts() {
      const page = await context.newPage();
      await page.goto(`chrome://extensions/?id=${id}`);
      await page.locator('#allow-user-scripts').click();
      await page.close();
    },
    async close() {
      await context.close();
      fs.rmSync(profile, { recursive: true, force: true });
    },
  };
}

/**
 * The Firefox processes started and not closed yet, with their profiles:
 * Playwright ends its Chromium when this process exits, nothing ends a
 * Firefox started here. A test file stopped mid-way (harness.mjs's bound on
 * a file) ends them with killBrowsers(), as does this process's exit.
 */
const firefoxes = new Map();

/** Every Firefox still running killed, its profile removed: synchronous, for an exiting process. */
export function killBrowsers() {
  for (const [proc, profile] of firefoxes) {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    fs.rmSync(profile, { recursive: true, force: true });
  }
  firefoxes.clear();
}
process.on('exit', killBrowsers);

/**
 * Firefox in a temporary profile with `prefs`, and a WebDriver BiDi session
 * with it (no driver binary: Firefox speaks BiDi itself): `bidi(method,
 * params)`, and `close()`, which ends it and removes the profile.
 */
async function startFirefox(extra) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-ext-firefox-'));
  const downloads = path.join(profile, 'downloads');
  fs.mkdirSync(downloads);
  const prefs = {
    // Saved files in the profile, never the person's Downloads folder (which
    // every run at once would share), and a PDF saved, not opened in a tab
    // that comes to the front (the export page's or the panel's own tab
    // then in the background).
    'browser.download.folderList': 2,
    'browser.download.dir': downloads,
    'browser.download.useDownloadDir': true,
    'browser.download.always_ask_before_handling_new_types': false,
    'pdfjs.disabled': true,
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.homepage_override.mstone': 'ignore',
    'datareporting.policy.dataSubmissionEnabled': false,
    'toolkit.telemetry.enabled': false,
    'app.update.enabled': false,
    'extensions.update.enabled': false,
    'browser.safebrowsing.malware.enabled': false,
    'browser.safebrowsing.phishing.enabled': false,
    'network.captive-portal-service.enabled': false,
    'network.connectivity-service.enabled': false,
    'browser.newtabpage.enabled': false,
    ...extra,
  };
  fs.writeFileSync(path.join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n'));
  const proc = spawn(process.env.FIREFOX || 'firefox', ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    // MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: since Firefox 161 BiDi evaluates no script in
    // an extension's page (moz-extension://) without it ("unsupported operation:
    // System access is required"), so page() never saw one load; older ones ignore it.
    env: { ...process.env, TZ: 'UTC', MOZ_CRASHREPORTER_DISABLE: '1', MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });
  firefoxes.set(proc, profile);
  let socket = null;
  try {
    return await session(proc, profile, (opened) => {
      socket = opened;
    });
  } catch (e) {
    // No session: this Firefox ended, not left running to keep the test file alive.
    if (socket !== null) socket.close();
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    firefoxes.delete(proc);
    fs.rmSync(profile, { recursive: true, force: true });
    throw e;
  }
}

/** The BiDi session with the Firefox `proc` just started (its socket given to `opening` first), as startFirefox() answers it. */
async function session(proc, profile, opening) {
  const endpoint = await new Promise((resolve, reject) => {
    let seen = '';
    const on = (chunk) => {
      seen += chunk;
      const found = /WebDriver BiDi listening on (ws:\/\/\S+)/.exec(seen);
      if (found) resolve(found[1]);
    };
    proc.stdout.on('data', on);
    proc.stderr.on('data', on);
    proc.on('exit', (code) => reject(new Error(`firefox exited (${code}): ${seen.slice(-2000)}`)));
    // Not started at all (no `firefox` on PATH, FIREFOX naming none): said, rather than waiting forever.
    proc.on('error', (error) => reject(new Error(`firefox didn't start (${error.message}): set FIREFOX to its binary`)));
  });
  const socket = new WebSocket(`${endpoint}/session`);
  opening(socket);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let n = 0;
  const waiting = new Map();
  socket.onmessage = (event) => {
    const m = JSON.parse(event.data);
    const w = m.id && waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.type === 'error') w.reject(new Error(`${m.error}: ${m.message}`));
    else w.resolve(m.result);
  };
  // Firefox gone (crashed, killed): what waits for it fails, and so does anything asked after,
  // rather than waiting forever for an answer that can't come (a closed socket drops what it is sent).
  let closed = null;
  socket.onclose = () => {
    closed = new Error('firefox closed its BiDi session');
    for (const w of waiting.values()) w.reject(closed);
    waiting.clear();
  };
  const bidi = (method, params = {}) => new Promise((resolve, reject) => {
    if (closed !== null) {
      reject(closed);
      return;
    }
    n += 1;
    waiting.set(n, { resolve, reject });
    socket.send(JSON.stringify({ id: n, method, params }));
  });
  await bidi('session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  async function close() {
    try {
      await bidi('browser.close');
    } catch {
      // Already gone.
    }
    socket.close();
    proc.kill();
    // Ended already (its exit code, or the signal that ended it, as a crash's): nothing to wait for.
    await new Promise((r) => (proc.exitCode !== null || proc.signalCode !== null ? r() : proc.on('exit', r)));
    firefoxes.delete(proc);
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return { bidi, close };
}

/** Firefox with the extension in `extension` installed as a temporary add-on. */
async function firefox({ extension, proxyPort, prefs = {} }) {
  const proxy = {
    'network.proxy.type': 1,
    'network.proxy.ssl': '127.0.0.1',
    'network.proxy.ssl_port': proxyPort,
    'network.proxy.http': '127.0.0.1',
    'network.proxy.http_port': proxyPort,
    'network.proxy.no_proxies_on': '',
    'network.proxy.allow_hijacking_localhost': true,
  };
  const { bidi, close } = await startFirefox({ ...proxy, ...prefs });
  const evaluate = async (context, expression) => {
    const r = await bidi('script.evaluate', { expression, target: { context }, awaitPromise: true, resultOwnership: 'none', serializationOptions: { maxObjectDepth: 64 } });
    if (r.type === 'exception') throw new Error(r.exceptionDetails.text);
    return deserialize(r.result);
  };
  const navigate = (context, url) => bidi('browsingContext.navigate', { context, url, wait: 'complete' });
  const open = async (url) => {
    const { context } = await bidi('browsingContext.create', { type: 'tab' });
    await navigate(context, url);
    return context;
  };
  /**
   * Since Firefox 161 an extension's page is in BiDi's "privileged scope", where
   * browsingContext.activate and setViewport refuse it ("The command does not
   * support browsing contexts in privileged scope"; older ones take it): true
   * once `command` went through, false when refused so, for the caller to do
   * the same from the browser's own window (`inChrome`).
   */
  const privileged = (command) => command.then(() => true, (e) => {
    if (/privileged scope/.test(e.message)) return false;
    throw e;
  });
  /**
   * `body` run in the browser's window (system access, allowed at the start),
   * with `navigable` the browsing context `context` is, `browser` its <browser>
   * element, and Firefox's remote agent's TabManager and windowManager, which
   * its own commands use.
   */
  const inChrome = async (context, body) => {
    const { contexts } = await bidi('browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 });
    const module = (name) => `ChromeUtils.importESModule('chrome://remote/content/shared/${name}.sys.mjs')`;
    await evaluate(contexts[0].context, `(async () => {
      const { NavigableManager } = ${module('NavigableManager')};
      const { TabManager } = ${module('TabManager')};
      const { windowManager } = ${module('WindowManager')};
      const navigable = NavigableManager.getBrowsingContextById(${JSON.stringify(context)});
      const browser = navigable.embedderElement;
      ${body}
      return true;
    })()`);
  };
  let driver;
  try {
    await bidi('webExtension.install', { extensionData: { type: 'path', path: extension } });
    driver = await open(DRIVER);
    await evaluate(driver, `${SEND}; 1`);
  } catch (e) {
    // Not started as asked: ended, not left running to keep the test file alive (as chromium()).
    await close();
    throw e;
  }
  const send = (message) => evaluate(driver, `window.__send(${JSON.stringify(message)}).then((a) => JSON.stringify(a))`).then((t) => JSON.parse(t));
  return {
    name: 'firefox',
    /**
     * An extension page, opened by the extension (BiDi navigates no
     * moz-extension URL); with `window`, in a window of its own (as the
     * sidebar is beside the tabs: a key reaches only the focused tab).
     */
    async page(file, { window = false } = {}) {
      await send({ ilcontoTest: 'open-page', path: file, window });
      let last = 'not listed';
      const opened = await settled(async () => {
        const tree = await bidi('browsingContext.getTree', {});
        const found = tree.contexts.find((c) => c.url.startsWith('moz-extension://') && c.url.endsWith(file));
        // Listed once its navigation commits: answered once it has loaded (its script ran).
        if (found) last = await evaluate(found.context, 'document.readyState').catch((e) => e.message);
        return last === 'complete' && found.context;
      });
      if (!opened) throw new Error(`${file} didn't open (${last})`);
      await started((e) => evaluate(opened, e), file);
      return opened;
    },
    allowUserScripts: async () => {},
    async find(part) {
      const tree = await bidi('browsingContext.getTree', {});
      const found = tree.contexts.find((c) => c.url.includes(part));
      return found ? found.context : null;
    },
    /** The background page started again: the extension loaded again (its storage stays), the driver's page with it. */
    async restartBackground() {
      await send({ ilcontoTest: 'reload-extension' });
      await this.reconnect();
    },
    /** After the extension loaded again (its storage stays): the driver's page loaded again, once the background answers. */
    async reconnect() {
      await new Promise((r) => setTimeout(r, 1500));
      await eventually(async () => {
        await navigate(driver, DRIVER);
        await evaluate(driver, `${SEND}; 1`);
        return Promise.race([send({ ilcontoTest: 'tabs' }), new Promise((r) => setTimeout(() => r(null), 1000))]);
      }, "the extension's background didn't start again");
    },
    /**
     * A person's click on `selector`: the pointer's input, as a user's
     * (handling user input), once the element can take it, as Playwright
     * waits in Chromium: in view, the same place twice 50 ms apart (a page
     * still drawing moves it) and not covered at its centre. As Playwright
     * does, the press checks where it lands: the pointer's events that
     * reach something else (the page drew above the element between its
     * pointerdown and pointerup, so the click went to their common
     * ancestor: network.e2e.mjs's "Ask" lost so, CI run 52786918488) are
     * held from the page and the element is pressed again, as is one the
     * page moved away before the press landed (BiDi refuses it, nothing
     * pressed); 30 s at most.
     */
    async click(context, selector) {
      const deadline = Date.now() + 30_000;
      const target = JSON.stringify(selector);
      let state = 'not found';
      for (;;) {
        state = await evaluate(context, `(async () => {
          const el = document.querySelector(${target});
          if (!el) return 'missing';
          el.scrollIntoView({ block: 'center', inline: 'center' });
          const at = () => JSON.stringify(el.getBoundingClientRect());
          const before = at();
          await new Promise((r) => setTimeout(r, 50));
          if (!el.isConnected) return 'redrawn';
          if (at() !== before) return 'moving';
          const box = el.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) return 'not displayed';
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
          return hit !== null && el.contains(hit) ? 'ready' : 'covered';
        })()`);
        if (state === 'ready') {
          const token = String(Math.random());
          // Each trusted pointer and mouse event of the press, at the window first: one that lands
          // outside the element is held from the page and noted; the element's click is noted.
          await evaluate(context, `(() => {
            const el = document.querySelector(${target});
            const press = { token: ${JSON.stringify(token)}, clicked: false, missed: null };
            const types = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
            const check = (e) => {
              if (!e.isTrusted) return;
              if (el !== null && el.isConnected && el.contains(e.target)) {
                if (e.type === 'click') press.clicked = true;
                return;
              }
              e.preventDefault();
              e.stopImmediatePropagation();
              const t = e.target;
              if (press.missed === null) press.missed = e.type + ' on ' + (t.id ? '#' + t.id : t.className || t.nodeName);
            };
            for (const type of types) window.addEventListener(type, check, true);
            press.stop = () => { for (const type of types) window.removeEventListener(type, check, true); };
            window.__ilcontoPress = press;
            return true;
          })()`);
          const found = await bidi('script.evaluate', { expression: `document.querySelector(${target})`, target: { context }, awaitPromise: false, resultOwnership: 'root' });
          let pressed = 'not pressed';
          if (found.type !== 'exception' && found.result.type === 'node') {
            const element = { sharedId: found.result.sharedId };
            pressed = await bidi('input.performActions', {
              context,
              actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: 0, y: 0, origin: { type: 'element', element } }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }],
            }).then(() => null, (e) => e);
            await bidi('input.releaseActions', { context });
            // Moved out of the pointer's reach before it pressed: nothing was clicked.
            if (pressed !== null && !/move target out of bounds/.test(pressed.message)) throw new Error(`${selector}: ${pressed.message}`);
          }
          // Where the press landed, once its click came (or one of its events missed); a page the
          // click closed or navigated away from has no press left: it landed. Never pressed twice
          // while the first press may still land.
          const where = () => evaluate(context, `(() => {
            const press = window.__ilcontoPress;
            if (!press || press.token !== ${JSON.stringify(token)}) return 'gone';
            return press.clicked ? 'clicked' : press.missed === null ? null : 'missed: ' + press.missed;
          })()`).catch(() => 'gone');
          const landed = pressed === null ? await settled(where, Math.max(0, deadline - Date.now())) : 'not pressed';
          if (landed !== 'gone') await evaluate(context, `(() => { if (window.__ilcontoPress) window.__ilcontoPress.stop(); delete window.__ilcontoPress; return true; })()`).catch(() => {});
          if (landed === 'clicked' || landed === 'gone') return;
          if (!landed) throw new Error(`${selector}: pressed, but no click reached it, nor anything else, in 30 s`);
          state = landed;
        }
        if (Date.now() > deadline) throw new Error(`no ${selector} to click (${state})`);
        await new Promise((r) => setTimeout(r, 50));
      }
    },
    /** A person's key: 'Tab', 'Shift+Tab', 'Enter', 'Space', 'ArrowLeft' or 'ArrowRight' (Firefox clicks for Enter only in the tab at the front). */
    async press(context, key) {
      const keys = key.split('+').map((k) => KEYS[k] || k);
      await bidi('input.performActions', {
        context,
        actions: [{ type: 'key', id: 'keyboard', actions: [...keys.map((value) => ({ type: 'keyDown', value })), ...keys.reverse().map((value) => ({ type: 'keyUp', value }))] }],
      });
      await bidi('input.releaseActions', { context });
    },
    async viewport(context, width, height) {
      const done = await privileged(bidi('browsingContext.setViewport', { context, viewport: { width, height } }));
      if (done) return;
      // As setViewport sizes a context: its <browser> element, then the page's resize awaited.
      await inChrome(context, `browser.style.setProperty('height', '${height}px');
        browser.style.setProperty('width', '${width}px');
        browser.ownerDocument.synchronouslyUpdateRemoteBrowserDimensions(true);`);
      await eventually(() => evaluate(context, `window.innerWidth === ${width} && window.innerHeight === ${height}`), `the page didn't take the viewport ${width}x${height}`);
    },
    async screenshot(context, file) {
      const { data } = await bidi('browsingContext.captureScreenshot', { context, origin: 'document' });
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async front(context) {
      if (await privileged(bidi('browsingContext.activate', { context }))) return;
      // As activate brings a tab to the front: its window focused, the tab selected.
      await inChrome(context, `const tab = TabManager.getTabForBrowsingContext(navigable);
        await Promise.all([windowManager.focusWindow(TabManager.getWindowForTab(tab)), TabManager.selectTab(tab)]);`);
      await settled(() => evaluate(context, "document.visibilityState === 'visible' && document.hasFocus()"));
    },
    open,
    navigate,
    reload: (context) => bidi('browsingContext.reload', { context, wait: 'complete' }),
    evaluate: (context, expression) => evaluate(context, typeof expression === 'function' ? `(${expression})()` : expression),
    closeTab: (context) => bidi('browsingContext.close', { context }),
    send,
    close,
  };
}

/** WebDriver's codes for the keys the tests press. */
const KEYS = { Tab: '\uE004', Shift: '\uE008', Enter: '\uE006', Space: ' ', ArrowLeft: '\uE012', ArrowRight: '\uE014' };

/** A BiDi remote value as plain JSON. */
function deserialize(value) {
  switch (value.type) {
    case 'undefined':
    case 'null':
      return null;
    case 'string':
    case 'number':
    case 'boolean':
      return value.value;
    case 'array':
      return value.value.map(deserialize);
    case 'object':
      return Object.fromEntries(value.value.map(([k, v]) => [typeof k === 'string' ? k : deserialize(k), deserialize(v)]));
    default:
      return `[${value.type}]`;
  }
}

export async function launch(name, options) {
  return name === 'chromium' ? chromium(options) : firefox(options);
}

/**
 * Why `name`, in a temporary profile, won't load the folder `dir` as an
 * extension, as loading it unpacked (Chromium) or as a temporary add-on
 * (Firefox) asks; null if it loads it. Chromium through its DevTools
 * protocol's Extensions.loadUnpacked, Firefox through BiDi's
 * webExtension.install.
 */
export async function loadError(name, dir) {
  if (name === 'chromium') {
    const { chromium: browserType } = await import('playwright-core');
    const browser = await browserType.launch({ channel: 'chromium', headless: true, args: ['--enable-unsafe-extension-debugging'] });
    try {
      const cdp = await browser.newBrowserCDPSession();
      await cdp.send('Extensions.loadUnpacked', { path: dir });
      return null;
    } catch (e) {
      return e.message;
    } finally {
      await browser.close();
    }
  }
  const { bidi, close } = await startFirefox({});
  try {
    await bidi('webExtension.install', { extensionData: { type: 'path', path: dir } });
    return null;
  } catch (e) {
    return e.message;
  } finally {
    await close();
  }
}

export const BROWSERS = (process.env.ILCONTO_BROWSERS || 'chromium,firefox').split(',').filter(Boolean);
