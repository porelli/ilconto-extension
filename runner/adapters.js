// Il Conto extension: the adapters page (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Lists the adapters (shipped with the extension, and the person's local
// ones, local and unreviewed, with the capabilities that need trust
// flagged), adds a local adapter from its adapter.json and adapter.js (after
// asking the browser for its hosts), and guides the person, the first time,
// through allowing user scripts, which local adapters run as (design,
// Decision 1): Chrome asks for it once per extension; Firefox needs nothing.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, () => {
  'use strict';

  /** What the page says of the user-script state, and the steps to change it. */
  function guide(state, firefox, extensionId) {
    if (state === 'on') {
      return {
        text: firefox
          ? 'Firefox runs local adapters as user scripts: there is nothing to switch on.'
          : 'User scripts are allowed: local adapters can run.',
        steps: [],
        open: false,
      };
    }
    if (state === 'unsupported') {
      return {
        text: firefox
          ? "This version of Firefox can't run user scripts, so local adapters can't run: update Firefox."
          : "This version of Chrome can't run user scripts, so local adapters can't run: update Chrome (135 or later).",
        steps: [],
        open: false,
      };
    }
    return {
      text: 'Local adapters run as user scripts, which Chrome asks you to allow once for the extension.',
      steps: [
        "Press Open Il Conto's details (or open chrome://extensions and choose Details under Il Conto).",
        'Switch on Allow User Scripts.',
        'Come back here and press Check again.',
      ],
      open: true,
      url: `chrome://extensions/?id=${extensionId}`,
    };
  }

  /** The adapter.json and adapter.js among `files` ({name, text}), or why not. */
  function chosen(files) {
    const json = files.filter((f) => f.name.endsWith('.json'));
    const js = files.filter((f) => f.name.endsWith('.js'));
    if (json.length !== 1 || js.length !== 1) return { error: 'Choose one adapter.json and one adapter.js.' };
    let manifest;
    try {
      manifest = JSON.parse(json[0].text);
    } catch {
      return { error: `${json[0].name} isn't JSON.` };
    }
    if (!manifest || !Array.isArray(manifest.hosts)) return { error: `${json[0].name} declares no hosts.` };
    return { manifest, source: js[0].text };
  }

  const origins = (hosts) => hosts.map((h) => `https://${h}/*`);

  /** One adapter's entry in the list. */
  function entry(doc, adapter, onRemove) {
    const li = doc.createElement('li');
    li.className = 'be-adapter';
    li.dataset.id = adapter.id;
    const name = doc.createElement('div');
    name.className = 'be-adapter-name';
    name.textContent = `${adapter.name} ${adapter.version}`;
    for (const cap of adapter.trust) {
      const flag = doc.createElement('span');
      flag.className = 'be-trust';
      flag.textContent = `${cap === 'page_script' ? 'runs code in the page' : 'reads headers the page sends'}: needs trust`;
      name.appendChild(flag);
    }
    const meta = doc.createElement('div');
    meta.className = 'be-adapter-meta';
    const review = adapter.review === 'shipped' ? 'Shipped with the extension' : 'Local, unreviewed';
    meta.textContent = `${review} · by ${adapter.maintainer} · reaches ${adapter.hosts.join(', ')}`;
    li.append(name, meta);
    if (adapter.origin === 'local') {
      const remove = doc.createElement('button');
      remove.type = 'button';
      remove.className = 'be-link';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => onRemove(adapter.id));
      li.appendChild(remove);
    }
    return li;
  }

  /** The page over `doc`, talking to the background through `api`. */
  function createPage(doc, api, firefox) {
    const $ = (id) => doc.getElementById(id);
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      throw new Error((answer && answer.error && answer.error.message) || 'the extension didn\'t answer');
    };
    let picked = null;

    function status(text, kind) {
      const el = $('be-add-status');
      el.textContent = text;
      el.className = `be-status ${kind}`;
    }

    async function refresh() {
      const listed = await ask({ action: 'adapters-list' });
      const said = guide(listed.userScripts, firefox, api.runtime.id);
      $('be-us-state').textContent = said.text;
      const steps = $('be-us-steps');
      steps.replaceChildren(...said.steps.map((s) => Object.assign(doc.createElement('li'), { textContent: s })));
      steps.hidden = said.steps.length === 0;
      $('be-us-open').hidden = !said.open;
      $('be-us-open').dataset.url = said.url || '';
      const list = $('be-list');
      list.replaceChildren(...listed.adapters.map((a) => entry(doc, a, remove)));
      $('be-list-empty').hidden = listed.adapters.length > 0;
      return listed;
    }

    async function remove(id) {
      await ask({ action: 'adapter-remove', id });
      await refresh();
    }

    async function pick(fileList) {
      const files = await Promise.all([...fileList].map(async (f) => ({ name: f.name, text: await f.text() })));
      picked = chosen(files);
      $('be-add').disabled = picked.error !== undefined;
      if (picked.error) status(picked.error, 'error');
      else status('', '');
      return picked;
    }

    async function add() {
      if (!picked || picked.error) return false;
      const wanted = { origins: origins(picked.manifest.hosts) };
      const granted = (await api.permissions.contains(wanted)) || (await api.permissions.request(wanted));
      if (!granted) {
        status(`The adapter needs to reach ${picked.manifest.hosts.join(', ')}: allow it to add the adapter.`, 'error');
        return false;
      }
      try {
        const id = await ask({ action: 'adapter-install', manifest: picked.manifest, source: picked.source });
        status(`Added ${id}.`, 'success');
      } catch (error) {
        status(`Not added: ${error.message}`, 'error');
        return false;
      }
      await refresh();
      return true;
    }

    $('be-us-check').addEventListener('click', () => refresh());
    $('be-us-open').addEventListener('click', () => api.tabs.create({ url: $('be-us-open').dataset.url }));
    $('be-add-files').addEventListener('change', (event) => pick(event.target.files));
    $('be-add').addEventListener('click', () => add());
    return { refresh, pick, add, remove };
  }

  /** Firefox (Chrome has a `browser` namespace too, without getBrowserInfo). */
  const isFirefox = (root) => typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';

  function start(root) {
    const firefox = isFirefox(root);
    const page = createPage(root.document, root.browser || root.chrome, firefox);
    root.IlContoAdaptersPage = page;
    page.refresh();
  }

  return { guide, chosen, origins, entry, createPage, isFirefox, start };
});
