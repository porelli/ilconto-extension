// Il Conto extension: the publishing page (ADR-1182 decisions 1, 2, 4
// and 5), opened from the adapters page's "Publish your adapters".
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Set up once (an id prefix, a name shown as the repository's, a
// passphrase), or import a key made elsewhere; then the key's public half
// to give others, "Export the key" and "Make a new key". "Publish" packs
// the adapters the person ticks (runner/publishing.js, in this page: the
// passphrase opens the key here and is never kept), scans them, and saves
// the signed files as a zip, with how to upload them anywhere over https;
// the address they were uploaded to is then said with the key, to give
// others. A finding stops it: the file, the rule, and the file itself to
// read.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n) => {
  'use strict';

  /** A scan's rule, in words (Il Conto's check_fixture's, and the token rule). */
  const RULES = { seen: 'publish_rule_seen', token_not_synthetic: 'publish_rule_token' };

  /** The repository's files as one zip (fflate's), by path. */
  const zipOf = (files, libs) => libs.zipSync(Object.fromEntries(Object.entries(files).map(([p, text]) => [p, libs.strToU8(text)])), { level: 6 });

  /** What others are given: the address, the key and the name. */
  const giveText = (state, address, t) => t('publish_give', { address, key: state.pub.split('\n').filter((l) => l !== '' && !l.startsWith('untrusted comment:'))[0], name: state.name });

  /**
   * The page over `doc`; `env` is { publishing (runner/publishing.js's),
   * libs (vendor/libs), save(name, bytes, type) }.
   */
  function createPage(doc, env) {
    const $ = (id) => doc.getElementById(id);
    const make = (tag, props = {}) => Object.assign(doc.createElement(tag), props);
    const t = I18n.words(I18n.here());
    let state = { set: false };
    let made = null;
    // The list's inputs, as drawn: each adapter's box, what changed, its country.
    let inputs = [];

    function status(id, text, kind) {
      const el = $(id);
      el.textContent = text;
      el.className = `be-status ${kind}`;
      el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    }
    const why = (error) => t.word(error);

    /** One of the person's adapters, ticked to publish, or why it can't be. */
    function adapterItem(a) {
      const li = make('li', { className: 'be-adapter' });
      li.dataset.id = a.id;
      const box = make('input', { type: 'checkbox', id: `be-pub-pick-${a.id}`, disabled: a.why !== null });
      box.dataset.id = a.id;
      const row = { id: a.id, box, changes: null, country: null };
      inputs.push(row);
      const label = make('label', { textContent: `${a.name} ${a.version}` });
      label.setAttribute('for', box.id);
      const head = make('div', { className: 'be-adapter-name' });
      head.append(box, label);
      li.appendChild(head);
      const as = a.kind === 'recipe' ? t('publish_as_recipe', { id: a.as }) : t('publish_as_code', { id: a.as });
      li.appendChild(make('div', { className: 'be-adapter-meta', textContent: a.repairs ? `${as} ${t('publish_repairs', a.repairs)}` : as }));
      if (a.why !== null) li.appendChild(make('div', { className: 'be-adapter-meta', textContent: t(a.why, { name: a.name }) }));
      else {
        const said = make('input', { type: 'text', className: 'be-pub-changes', maxLength: 500 });
        said.dataset.id = a.id;
        said.setAttribute('aria-label', t('publish_changes_label', { name: a.name }));
        said.setAttribute('placeholder', t('publish_changes_placeholder', { version: a.version }));
        li.appendChild(said);
        row.changes = said;
        if (a.kind === 'recipe' && a.country === null) {
          const country = make('input', { type: 'text', className: 'be-pub-country', maxLength: 2 });
          country.dataset.id = a.id;
          country.setAttribute('aria-label', t('publish_country_label', { name: a.name }));
          country.setAttribute('placeholder', 'CA');
          li.appendChild(country);
          row.country = country;
        }
      }
      return li;
    }

    async function refresh() {
      state = await env.publishing.state();
      $('be-pub-setup').hidden = state.set;
      $('be-pub-key').hidden = !state.set;
      $('be-pub-adapters').hidden = !state.set;
      if (state.set) {
        $('be-pub-who').textContent = t('publish_who', { name: state.name, prefix: state.prefix, key: state.keyId });
        $('be-pub-public').value = state.pub;
        const change = $('be-pub-key-change');
        change.hidden = state.keyChange === null && state.previous.length === 0;
        if (!change.hidden) change.textContent = state.keyChange !== null ? t('publish_key_changed_signed', state.keyChange) : t('publish_key_changed_unsigned', { from: state.previous.at(-1).keyId, to: state.keyId });
        const list = await env.publishing.publishable();
        inputs = [];
        $('be-pub-list').replaceChildren(...list.map(adapterItem));
        $('be-pub-none').hidden = list.length > 0;
        if (state.address) $('be-pub-address').value = state.address;
      }
      return state;
    }

    async function setup() {
      if ($('be-pub-pass').value !== $('be-pub-pass2').value) {
        status('be-pub-setup-status', t('publish_passphrases_differ'), 'error');
        return false;
      }
      try {
        await env.publishing.setup({ prefix: $('be-pub-prefix').value, name: $('be-pub-name').value, passphrase: $('be-pub-pass').value });
      } catch (error) {
        status('be-pub-setup-status', why(error), 'error');
        return false;
      }
      $('be-pub-pass').value = '';
      $('be-pub-pass2').value = '';
      status('be-pub-setup-status', '', '');
      status('be-pub-key-status', t('publish_set_up'), 'success');
      await refresh();
      return true;
    }

    /** "Import a key": its .key and .pub files, the passphrase, and (here for the first time) the prefix and name above. */
    async function importKey(fileList) {
      const files = await Promise.all([...(fileList || [])].map(async (f) => ({ name: f.name, text: await f.text() })));
      const key = files.find((f) => f.name.endsWith('.key'));
      const pub = files.find((f) => f.name.endsWith('.pub'));
      if (!key || !pub) {
        status('be-pub-setup-status', t('publish_import_choose'), 'error');
        return false;
      }
      try {
        await env.publishing.importKey({ key: key.text, pub: pub.text, passphrase: $('be-pub-import-pass').value, prefix: $('be-pub-prefix').value, name: $('be-pub-name').value });
      } catch (error) {
        status('be-pub-setup-status', why(error), 'error');
        return false;
      }
      $('be-pub-import-pass').value = '';
      status('be-pub-key-status', t('publish_imported'), 'success');
      await refresh();
      return true;
    }

    async function exportKey() {
      const files = await env.publishing.exportKey();
      for (const [name, text] of Object.entries(files)) env.save(name, env.libs.strToU8(text), 'application/octet-stream');
      status('be-pub-key-status', t('publish_exported', { files: Object.keys(files).join(', ') }), 'success');
      return files;
    }

    async function newKey() {
      try {
        await env.publishing.newKey({ passphrase: $('be-pub-new-pass').value, oldPassphrase: $('be-pub-old-pass').value });
      } catch (error) {
        status('be-pub-key-status', why(error), 'error');
        return false;
      }
      $('be-pub-new-pass').value = '';
      $('be-pub-old-pass').value = '';
      status('be-pub-key-status', t('publish_new_key_made'), 'success');
      await refresh();
      return true;
    }

    function save() {
      env.save(`${state.prefix}-adapters.zip`, zipOf(made.files, env.libs), 'application/zip');
    }

    /** "Publish": the ticked adapters packed, scanned and signed, then saved as a zip. */
    async function publish() {
      const chosen = inputs.filter((r) => r.box.checked);
      const ids = chosen.map((r) => r.id);
      const details = Object.fromEntries(chosen.map((r) => [r.id, { changes: r.changes ? r.changes.value : '', ...(r.country ? { country: r.country.value } : {}) }]));
      $('be-pub-findings').replaceChildren();
      $('be-pub-done').hidden = true;
      let got;
      try {
        got = await env.publishing.prepare({ ids, passphrase: $('be-pub-passphrase').value, details });
      } catch (error) {
        status('be-pub-status', why(error), 'error');
        return null;
      }
      $('be-pub-passphrase').value = '';
      if (got.findings) {
        status('be-pub-status', t('publish_found', { count: got.findings.length }), 'error');
        $('be-pub-findings').replaceChildren(...got.findings.map((f) => {
          const li = make('li', { className: 'be-adapter' });
          li.appendChild(make('div', { className: 'be-adapter-meta', textContent: t('publish_finding', { id: f.id, file: f.file, rule: RULES[f.rule] ? t(RULES[f.rule]) : f.rule }) }));
          const file = make('details');
          file.appendChild(make('summary', { textContent: t('publish_finding_open', { file: f.file }) }));
          file.appendChild(make('pre', { textContent: f.text }));
          li.appendChild(file);
          return li;
        }));
        return got;
      }
      made = got;
      save();
      status('be-pub-status', t('publish_saved', { count: got.index.packs.length, file: `${state.prefix}-adapters.zip` }), 'success');
      $('be-pub-done').hidden = false;
      return got;
    }

    /** The address the person uploaded the files to: https only, then what to give others. */
    async function address() {
      try {
        state = await env.publishing.setAddress($('be-pub-address').value);
      } catch (error) {
        status('be-pub-address-status', why(error), 'error');
        $('be-pub-give').hidden = true;
        return null;
      }
      status('be-pub-address-status', t('publish_address_kept'), 'success');
      $('be-pub-give').textContent = giveText(state, state.address, t);
      $('be-pub-give').hidden = false;
      return state.address;
    }

    $('be-pub-setup-ok').addEventListener('click', () => setup());
    $('be-pub-import-ok').addEventListener('click', () => importKey($('be-pub-import-files').files));
    $('be-pub-export').addEventListener('click', () => exportKey());
    $('be-pub-new-key-ok').addEventListener('click', () => newKey());
    $('be-pub-go').addEventListener('click', () => publish());
    $('be-pub-save').addEventListener('click', () => save());
    $('be-pub-address-ok').addEventListener('click', () => address());
    return { refresh, setup, importKey, exportKey, newKey, publish, save, address };
  }

  /** The publishing in a page of `root`'s: its key's crypto, its packs, Il Conto's pinned scans. */
  function environment(root) {
    const ext = root.browser || root.chrome;
    const libs = root.IlContoLibs;
    const subtle = root.crypto.subtle;
    const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const keys = root.IlContoKeys.createKeys({
      subtle,
      random: (n) => root.crypto.getRandomValues(new Uint8Array(n)),
      scrypt: (password, salt, options) => libs.scryptAsync(password, salt, options),
      blake2b: (bytes, options) => libs.blake2b(bytes, options),
    });
    const publishing = root.IlContoPublishing.createPublishing({
      api: ext,
      keys,
      packs: root.IlContoPacks,
      shape: root.IlContoRecipeAdapter,
      draft: root.IlContoDraft,
      runtime: root.IlContoAdapterRuntime,
      sha256: async (bytes) => hex(await subtle.digest('SHA-256', bytes)),
      now: () => new Date().toISOString(),
      seconds: () => Math.floor(Date.now() / 1000),
    });
    return {
      publishing,
      libs,
      /** Saves `bytes` as file `name`, through a download link. */
      save(name, bytes, type) {
        const url = root.URL.createObjectURL(new root.Blob([bytes], { type }));
        const link = Object.assign(root.document.createElement('a'), { href: url, download: name });
        root.document.body.appendChild(link);
        link.click();
        link.remove();
        root.setTimeout(() => root.URL.revokeObjectURL(url), 60_000);
      },
    };
  }

  function start(root) {
    I18n.localize(root.document, I18n.here());
    const page = createPage(root.document, environment(root));
    root.IlContoPublishPage = page;
    page.ready = page.refresh();
  }

  return { RULES, zipOf, giveText, createPage, environment, start };
});
