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
// read. Optionally, signed in to GitHub with a token for one repository,
// "Publish to GitHub" commits the same files there; "Forget GitHub"
// deletes the token and links to its revocation. The repository's feedback
// address ("Works for me", ADR-1184) is set here. "Submit to Il Conto"
// (ADR-1183, runner/submit.js) offers a published adapter to Il Conto's
// catalogue: until submissions open it says so and saves the submission as
// a zip; open, with GitHub, it opens a pull request.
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
   * The page over `doc`; `env` is { api (the extension's: permissions),
   * publishing (runner/publishing.js's), submit (runner/submit.js's), libs
   * (vendor/libs), save(name, bytes, type) }.
   */
  function createPage(doc, env) {
    const $ = (id) => doc.getElementById(id);
    const make = (tag, props = {}) => Object.assign(doc.createElement(tag), props);
    const t = I18n.words(I18n.here());
    let state = { set: false };
    let made = null;
    // The list's inputs, as drawn: each adapter's box, what changed, its country.
    let inputs = [];

    /** Says `text` beside the step (`id`), and in the page's one status region (`kind`: 'error', 'success' or ''). */
    function status(id, text, kind) {
      const el = $(id);
      el.textContent = text;
      el.className = `be-status ${kind}`;
      $('be-status').textContent = text;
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
        $('be-pub-feedback').value = state.feedback || '';
      }
      // GitHub, optional (ADR-1182 decision 3).
      $('be-gh').hidden = !state.set;
      const github = state.set && state.github ? state.github : null;
      $('be-gh-in').hidden = github !== null;
      $('be-gh-out').hidden = github === null;
      $('be-pub-go-github').hidden = github === null;
      $('be-gh-state').textContent = github === null ? t('github_signed_out') : t('github_signed_in', { repo: github.repo, branch: github.branch });
      await drawSubmit();
      return state;
    }

    /** "Sign in to GitHub": the browser's leave to reach its API, then the token checked and kept under the passphrase. */
    async function signIn() {
      const wanted = { origins: ['https://api.github.com/*'] };
      const granted = (await env.api.permissions.contains(wanted)) || (await env.api.permissions.request(wanted));
      if (!granted) {
        status('be-gh-status', t('github_needs_permission'), 'error');
        return false;
      }
      try {
        await env.publishing.signInGitHub({ token: $('be-gh-token').value, repo: $('be-gh-repo').value, passphrase: $('be-gh-pass').value });
      } catch (error) {
        status('be-gh-status', why(error), 'error');
        return false;
      }
      $('be-gh-token').value = '';
      $('be-gh-pass').value = '';
      status('be-gh-status', t('github_kept'), 'success');
      await refresh();
      return true;
    }

    /** "Forget GitHub": the token deleted, the browser's leave given back; GitHub's page revokes it there. */
    async function forget() {
      const { revoke } = await env.publishing.forgetGitHub();
      await env.api.permissions.remove({ origins: ['https://api.github.com/*'] }).catch(() => false);
      status('be-gh-status', t('github_forgotten'), 'success');
      $('be-gh-revoke').setAttribute('href', revoke);
      await refresh();
      return revoke;
    }

    /** The repository's feedback address, for "Works for me" (ADR-1184). */
    async function feedback() {
      try {
        state = await env.publishing.setFeedback($('be-pub-feedback').value);
      } catch (error) {
        status('be-pub-key-status', why(error), 'error');
        return null;
      }
      status('be-pub-key-status', state.feedback ? t('publish_feedback_kept', { address: state.feedback }) : t('publish_feedback_none'), 'success');
      return state.feedback;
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

    /** A scan's finding: the adapter, the file and the rule, and the file itself to read. */
    function findingItem(f) {
      const li = make('li', { className: 'be-adapter' });
      li.appendChild(make('div', { className: 'be-adapter-meta', textContent: t('publish_finding', { id: f.id, file: f.file, rule: RULES[f.rule] ? t(RULES[f.rule]) : f.rule }) }));
      const file = make('details');
      file.appendChild(make('summary', { textContent: t('publish_finding_open', { file: f.file }) }));
      file.appendChild(make('pre', { textContent: f.text }));
      li.appendChild(file);
      return li;
    }

    // ---- Submit to Il Conto (ADR-1183) ----

    let submitState = { config: { open: false }, adapters: [] };
    /** The adapter whose submission the form holds. */
    let submitting = null;

    /** One of the person's adapters: submit it, or why it can't be, and what was submitted of it. */
    function submitItem(a) {
      const li = make('li', { className: 'be-adapter' });
      li.dataset.id = a.id;
      li.appendChild(make('div', { className: 'be-adapter-name', textContent: `${a.name} ${a.version}` }));
      if (a.why !== null) li.appendChild(make('div', { className: 'be-adapter-meta', textContent: t(a.why, { name: a.name }) }));
      else {
        li.appendChild(make('div', { className: 'be-adapter-meta', textContent: t('submit_as', { name: a.as }) }));
        const go = make('button', { type: 'button', className: 'be-action-btn secondary', id: `be-sub-pick-${a.id}`, textContent: t('submit_pick', { name: a.name }) });
        go.dataset.id = a.id;
        go.addEventListener('click', () => chooseSubmit(a.id));
        li.appendChild(go);
      }
      if (a.submitted) {
        const done = a.submitted.pull ? t('submit_was_pulled', { version: a.submitted.version, url: a.submitted.pull.url }) : t('submit_was_saved', { version: a.submitted.version });
        li.appendChild(make('div', { className: 'be-adapter-meta', textContent: done }));
      }
      return li;
    }

    async function drawSubmit() {
      submitState = await env.submit.state();
      const cfg = submitState.config;
      $('be-sub').hidden = !state.set;
      $('be-sub-state').textContent = cfg.open ? t('submit_open', { repo: cfg.repository }) : t('submit_closed');
      $('be-sub-send').textContent = cfg.sendTo ? t('submit_send_to', { address: cfg.sendTo }) : t('submit_send_later');
      const ready = submitState.adapters.filter((a) => a.why === null);
      $('be-sub-none').hidden = ready.length > 0;
      $('be-sub-list').replaceChildren(...submitState.adapters.map(submitItem));
      const github = cfg.open && state.set && Boolean(state.github);
      $('be-sub-pull').hidden = !github;
      $('be-sub-github').hidden = !github;
      $('be-sub-needs-github').hidden = !cfg.open || github;
      if (submitting !== null && !ready.some((a) => a.id === submitting)) submitting = null;
      $('be-sub-form').hidden = submitting === null;
      return submitState;
    }

    /** "Submit <name>": the form for adapter `id`, its name and description proposed. */
    function chooseSubmit(id) {
      const a = submitState.adapters.find((x) => x.id === id);
      submitting = id;
      $('be-sub-which').textContent = t('submit_pick', { name: a.name });
      $('be-sub-name').value = a.as;
      for (const field of ['be-sub-desc', 'be-sub-desc-fr', 'be-sub-change', 'be-sub-change-fr']) $(field).value = '';
      $('be-sub-certify').checked = false;
      $('be-sub-findings').replaceChildren();
      status('be-sub-status', '', '');
      $('be-sub-form').hidden = false;
      $('be-sub-name').focus();
      return a;
    }

    /** What the person said of the submission in the form. */
    const said = () => ({
      name: $('be-sub-name').value,
      description: $('be-sub-desc').value,
      descriptionFr: $('be-sub-desc-fr').value,
      change: $('be-sub-change').value,
      changeFr: $('be-sub-change-fr').value,
      certify: $('be-sub-certify').checked,
    });

    /** A submission's scans found something: nothing left, each finding shown. */
    function submitFound(got) {
      status('be-sub-status', t('submit_found'), 'error');
      $('be-sub-findings').replaceChildren(...got.findings.map(findingItem));
      return got;
    }

    /** "Save the submission": its files and description as a zip, for the person to send where the configuration says. */
    async function submitSave() {
      $('be-sub-findings').replaceChildren();
      let got;
      try {
        got = await env.submit.save({ id: submitting, said: said() });
      } catch (error) {
        status('be-sub-status', why(error), 'error');
        return null;
      }
      if (got.findings) return submitFound(got);
      const file = `ilconto-submission-${got.name}-${got.version}.zip`;
      env.save(file, zipOf(got.files, env.libs), 'application/zip');
      status('be-sub-status', [t('submit_saved', { file }), got.sendTo ? t('submit_send_to', { address: got.sendTo }) : t('submit_send_later')].join(' '), 'success');
      await drawSubmit();
      return got;
    }

    /** "Open a pull request": submissions open and GitHub signed in, the token opened with the passphrase. */
    async function submitPull() {
      $('be-sub-findings').replaceChildren();
      let got;
      try {
        got = await env.submit.pullRequest({ id: submitting, said: said(), passphrase: $('be-sub-pass').value });
      } catch (error) {
        status('be-sub-status', why(error), 'error');
        return null;
      }
      $('be-sub-pass').value = '';
      if (got.findings) return submitFound(got);
      status('be-sub-status', t('submit_opened', { number: got.pull.number, url: got.pull.url }), 'success');
      await drawSubmit();
      return got;
    }

    function save() {
      env.save(`${state.prefix}-adapters.zip`, zipOf(made.files, env.libs), 'application/zip');
    }

    /** "Publish": the ticked adapters packed, scanned and signed, then saved as a zip (or, `toGitHub`, committed there). */
    async function publish(toGitHub = false) {
      const chosen = inputs.filter((r) => r.box.checked);
      const ids = chosen.map((r) => r.id);
      const details = Object.fromEntries(chosen.map((r) => [r.id, { changes: r.changes ? r.changes.value : '', ...(r.country ? { country: r.country.value } : {}) }]));
      $('be-pub-findings').replaceChildren();
      $('be-pub-done').hidden = true;
      let got;
      try {
        got = await (toGitHub ? env.publishing.publishGitHub : env.publishing.prepare)({ ids, passphrase: $('be-pub-passphrase').value, details });
      } catch (error) {
        status('be-pub-status', why(error), 'error');
        return null;
      }
      $('be-pub-passphrase').value = '';
      if (got.findings) {
        status('be-pub-status', t('publish_found', { count: got.findings.length }), 'error');
        $('be-pub-findings').replaceChildren(...got.findings.map(findingItem));
        return got;
      }
      made = got;
      if (toGitHub) {
        status('be-pub-status', t('github_published', { count: got.index.packs.length, commit: got.commit.slice(0, 12) }), 'success');
        $('be-pub-give').textContent = giveText(state, got.address, t);
        $('be-pub-give').hidden = false;
        $('be-pub-done').hidden = false;
        return got;
      }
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
    $('be-pub-go-github').addEventListener('click', () => publish(true));
    $('be-gh-signin').addEventListener('click', () => signIn());
    $('be-gh-forget').addEventListener('click', () => forget());
    $('be-pub-feedback-ok').addEventListener('click', () => feedback());
    $('be-pub-save').addEventListener('click', () => save());
    $('be-pub-address-ok').addEventListener('click', () => address());
    $('be-sub-save').addEventListener('click', () => submitSave());
    $('be-sub-pull').addEventListener('click', () => submitPull());
    return { refresh, setup, importKey, exportKey, newKey, publish, save, address, signIn, forget, feedback, chooseSubmit, submitSave, submitPull };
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
    // GitHub's API, from this page only (ADR-1182 decision 3; Submit's too, ADR-1183).
    const github = root.IlContoGitHub.createGitHub({ fetch: (url, init) => root.fetch(url, init) });
    const publishing = root.IlContoPublishing.createPublishing({
      api: ext,
      keys,
      packs: root.IlContoPacks,
      shape: root.IlContoRecipeAdapter,
      draft: root.IlContoDraft,
      runtime: root.IlContoAdapterRuntime,
      // The pinned runtime API's version, as the build's registry names it (scripts/build-adapters.mjs).
      runtimeApi: async () => (await packaged('runner/adapters/bundled.json')).runtime,
      github,
      githubApi: root.IlContoGitHub,
      sha256: async (bytes) => hex(await subtle.digest('SHA-256', bytes)),
      now: () => new Date().toISOString(),
      seconds: () => Math.floor(Date.now() / 1000),
    });
    const packaged = (file) => root.fetch(ext.runtime.getURL(file)).then((r) => r.json());
    const submit = root.IlContoSubmit.createSubmit({
      api: ext,
      // Where submissions go, built in (ADR-1183 decision 1).
      config: () => packaged(root.IlContoSubmit.CONFIG),
      publishing,
      runtime: root.IlContoAdapterRuntime,
      keys,
      github,
      bundled: async () => (await packaged('runner/adapters/bundled.json')).adapters,
      now: () => new Date().toISOString(),
    });
    return {
      api: ext,
      publishing,
      submit,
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
