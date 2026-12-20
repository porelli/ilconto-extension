// Il Conto extension: the catalogue page (stream X-6; Il Conto's ADR-0996).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The same entries and pages as the app's catalogue: browse what the
// person's signed repositories list (code adapters and recipes, one kind of
// entry: the institution and its icon, countries, what it fetches, who
// maintains it, the version, the permissions with the strongest flagged, the
// review state and the changes per version), add one (pick it, approve in
// plain text what it may reach and do, allow the browser to reach its
// domains, then sign in to the institution), approve an update that asks
// for more, and "Copy as a new adapter" (a local, unreviewed copy: added to
// the extension once approved, and its files and package saved as a zip).
// The checks are the background's (runner/catalogue.js); this page shows
// and asks. Opened as catalogue.html?repository=<id>&review=<id> (the
// popup's, the side panel's and Details' "Review" of an update waiting for
// approval, Design C), it opens that entry's approval at once. Its words
// are the extension's tables' (runner/i18n.js), in the page's language.
//
// Two pages share it (the redesign of 2026-12-19, step 5): the
// repositories, by address and key, are Settings › Catalogue's
// (runner/settings.html); what they list, its approvals and copies, the
// developer pages' catalogue (runner/catalogue.html). Each part works where
// its page has its elements, and both say what happened in the page's one
// status region (`#be-status`).
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n) => {
  'use strict';

  /** The words of the page's language (English in Node, where the tests choose theirs). */
  const english = () => I18n.words(I18n.BASE);

  /** What a capability that needs the person's trust does, in words. */
  const TRUST = { page_script: 'catalogue_trust_page_script', capture_header: 'catalogue_trust_capture_header', read_cookie: 'catalogue_trust_read_cookie' };
  const CAPABILITY = { ...TRUST, read_storage: 'catalogue_cap_read_storage', download: 'catalogue_cap_download', pdf: 'catalogue_cap_pdf', navigate: 'catalogue_cap_navigate' };
  const OUTPUTS = {
    accounts: 'catalogue_output_accounts',
    transactions: 'catalogue_output_transactions',
    balances: 'catalogue_output_balances',
    investments: 'catalogue_output_investments',
    statements: 'catalogue_output_statements',
    receipts: 'catalogue_output_receipts',
    grants: 'catalogue_output_grants',
    claims: 'catalogue_output_claims',
  };

  const list = (items) => items.join(', ');
  /** What the approval says above the known blocked hosts (ADR-1011). */
  const KNOWN_BLOCKED = 'catalogue_known_blocked';
  /** What the approval says above the known page writes (ADR-1011's amendment of 2026-11-27). */
  const KNOWN_WRITES = 'catalogue_known_writes';
  const callsText = (w, t) => (Array.isArray(w.aura_actions) ? ` ${t('catalogue_calls_aura', { actions: w.aura_actions.join(', ') })}`
    : Array.isArray(w.server_actions) ? ` ${t('catalogue_calls_server', { actions: w.server_actions.join(', ') })}` : '');
  const writeText = (w, t = english()) => `${w.method} ${w.url}${w.graphql ? ` ${t('catalogue_write_graphql')}` : ''}${w.refresh ? ` ${t('catalogue_write_refresh')}` : ''}${callsText(w, t)}`;
  const origins = (hosts) => hosts.map((h) => `https://${h}/*`);
  /** The page's language, for an entry's description and changes. */
  const say = (text, lang) => (text && Object.prototype.hasOwnProperty.call(text, lang) ? text[lang] : text && text.en) || '';

  /** A third party's grants (ADR-1002 decision 31) as words: "scripts", "style sheets and fonts", ... */
  const MAY_WORDS = { scripts: 'catalogue_may_scripts', styles: 'catalogue_may_styles', fonts: 'catalogue_may_fonts', images: 'catalogue_may_images', reads: 'catalogue_may_reads' };
  const mayList = (may, t) => {
    const words = ['scripts', 'styles', 'fonts', 'images', 'reads'].filter((m) => may.includes(m)).map((m) => t(MAY_WORDS[m]));
    return words.length === 1 ? words[0] : t('catalogue_list_and', { rest: words.slice(0, -1).join(', '), last: words.at(-1) });
  };

  /**
   * A third party, as the approval says it (ADR-1002 decision 31): whose it
   * isn't, why the adapter allows it, and what the page may load from it.
   */
  function partyText(review, party, t = english()) {
    const may = t('catalogue_party_may', { may: mayList(party.may, t) });
    return t('catalogue_party', { domain: party.domain, owner: review.institutions[0].name, purpose: party.purpose, may });
  }

  /** What Il Conto tells an adapter it already has (its `known`, Il Conto's ADR-1283, ADR-1329): each kind's sentence and name. */
  const KNOWN = { receipts: 'adapters_known_receipts', item_details: 'adapters_known_item_details' };
  const KNOWN_NAMES = { receipts: 'adapters_known_name_receipts', item_details: 'adapters_known_name_item_details' };
  const knownOf = (kinds) => (kinds || []).filter((k) => Object.prototype.hasOwnProperty.call(KNOWN, k));
  /** The approval's lines for `kinds` of `known`, of `stores` (names): each kind, then what it is. */
  function knownLines(kinds, stores, t = english()) {
    const known = knownOf(kinds);
    return known.length === 0 ? [] : [...known.map((k) => t(KNOWN[k], { stores: list(stores) })), t('adapters_known_hint')];
  }

  /** An entry's review state, in words. */
  function reviewText(entry, t = english()) {
    if (entry.source === 'recipe') return t('catalogue_review_recipe');
    if (entry.review.state === 'reviewed') return t('catalogue_review_reviewed', { reviewers: list(entry.review.reviewers) });
    return t('catalogue_review_unreviewed');
  }

  /**
   * Whose an entry of someone's repository is (ADR-1182 decision 6): its
   * repository's name, address and key, "Not reviewed by Il Conto"; null for
   * Il Conto's own catalogue's.
   */
  function someonesText(repository, t = english()) {
    if (repository.official) return null;
    return t('label_not_reviewed', { repository: repository.name, url: repository.url, key: repository.keyId });
  }

  /** Why an entry of someone's repository isn't offered: the id it would take (ADR-1182 decision 6). */
  function clashText(clash, t = english()) {
    if (clash.kind === 'bundled') return t('catalogue_clash_bundled');
    if (clash.kind === 'local') return t('catalogue_clash_local');
    return t('catalogue_clash_repository', { name: clash.name });
  }

  /** What an update adds (catalogue.widened's), as plain lines; none when it adds nothing. */
  function addedLines(added, t = english()) {
    const lines = [];
    if (added.hosts.length > 0) lines.push(t('catalogue_added_hosts', { hosts: list(added.hosts) }));
    for (const cap of added.capabilities) lines.push(t(TRUST[cap] ? 'catalogue_added_capability_trust' : 'catalogue_added_capability', { what: t(CAPABILITY[cap]) }));
    if (added.storage.length > 0) lines.push(t('catalogue_added_storage', { keys: list(added.storage) }));
    if ((added.cookies || []).length > 0) lines.push(t('catalogue_added_cookies', { names: list(added.cookies) }));
    if (added.headers.length > 0) lines.push(t('catalogue_added_headers', { headers: list(added.headers) }));
    if (added.captureHosts.length > 0) lines.push(t('catalogue_added_capture_hosts', { hosts: list(added.captureHosts) }));
    if ((added.capturePaths || []).length > 0) lines.push(t('catalogue_added_capture_paths', { paths: list(added.capturePaths) }));
    if ((added.fileTypes || []).length > 0) lines.push(t('catalogue_added_file_types', { types: list(added.fileTypes) }));
    if ((added.fileSize || []).length > 0) lines.push(t('catalogue_added_file_size', { bytes: added.fileSize[0] }));
    if (added.writes.length > 0) lines.push(t('catalogue_added_writes', { writes: added.writes.join('; ') }));
    if (added.thirdParties.length > 0) lines.push(t('catalogue_added_third_parties', { parties: list(added.thirdParties) }));
    if (knownOf(added.known).length > 0) lines.push(t('catalogue_added_known', { kinds: list(knownOf(added.known).map((k) => t(KNOWN_NAMES[k]))) }));
    return lines;
  }

  /**
   * What the person approves before an entry is added or updated (the
   * background's `catalogue-review`), as plain lines, and the button. An
   * update says first what it asks for that the approved version didn't
   * (domains, capabilities, storage, headers, writes, third parties), then
   * everything it may reach and do.
   */
  function approval(review, t = english()) {
    const lines = [];
    const someones = someonesText(review.repository, t);
    if (someones !== null) lines.push(someones);
    // A signed key change since the version in use was approved (ADR-1182 decision 5).
    if (review.key_change) lines.push(t('catalogue_key_changed', review.key_change));
    if (review.replaces !== null) lines.push(t('catalogue_replaces', { what: review.replaces }));
    if (review.update !== null) {
      lines.push(t('catalogue_updates', { name: review.name, from: review.update.version, to: review.version }));
      const added = addedLines(review.update.added, t);
      lines.push(...(added.length > 0 ? [t('catalogue_asks_more'), ...added] : [t('catalogue_asks_nothing')]));
    }
    lines.push(t('catalogue_entry_from', { name: review.name, version: review.version, repository: review.repository.name, review: reviewText(review, t) }));
    lines.push(t('catalogue_reach_only', { hosts: list(review.hosts) }));
    for (const said of review.host_purposes || []) lines.push(`${said.host}: ${said.purpose}.`);
    for (const party of review.third_parties) lines.push(partyText(review, party, t));
    lines.push(...knownLines(review.known, review.institutions.map((i) => i.name), t));
    if ((review.known_blocked || []).length > 0) {
      lines.push(t(KNOWN_BLOCKED));
      for (const k of review.known_blocked) lines.push(`${k.host}: ${k.note}`);
    }
    if ((review.known_page_writes || []).length > 0) {
      lines.push(t(KNOWN_WRITES));
      for (const k of review.known_page_writes) lines.push(`${k.method} ${k.url}: ${k.note}`);
    }
    lines.push(review.writes.length > 0 ? t('catalogue_may_send', { writes: review.writes.map((w) => writeText(w, t)).join('; ') }) : t('catalogue_sends_nothing'));
    for (const cap of review.trust) lines.push(t('catalogue_needs_trust', { what: t(TRUST[cap]) }));
    if (review.capture !== null) lines.push(t('catalogue_reads_headers', { headers: list(review.capture.headers), hosts: list(review.capture.hosts) }));
    if (review.storage.length > 0) lines.push(t('catalogue_reads_storage', { keys: list(review.storage) }));
    if ((review.cookies || []).length > 0) lines.push(t('catalogue_reads_cookies', { names: list(review.cookies) }));
    if (review.reads.includes('download')) lines.push(t('catalogue_downloads'));
    if (review.reads.includes('pdf')) lines.push(t('catalogue_it', { what: t(CAPABILITY.pdf) }));
    if (review.reads.includes('navigate')) lines.push(t('catalogue_it', { what: t(CAPABILITY.navigate) }));
    if (review.source === 'adapter') lines.push(t('catalogue_user_script'));
    return { lines, button: review.update !== null ? t('catalogue_approve_update') : t('catalogue_approve_add') };
  }

  /** The lines of an entry in the list: what it is, fetches and reaches, who keeps it, and its state here. */
  function entryLines(entry, lang, t = english()) {
    const institutions = list(entry.institutions.map((i) => i.name));
    const countries = list(entry.countries);
    const kind = entry.source === 'adapter'
      ? (entry.countries.length > 0 ? t('catalogue_entry_adapter_in', { institutions, countries }) : t('catalogue_entry_adapter', { institutions }))
      : (entry.countries.length > 0 ? t('catalogue_entry_recipe_in', { institutions, countries }) : t('catalogue_entry_recipe', { institutions }));
    const lines = [
      kind,
      t('catalogue_fetches', { outputs: list(entry.outputs.map((o) => (OUTPUTS[o] ? t(OUTPUTS[o]) : o))) }),
      t('catalogue_maintained', { maintainers: list(entry.maintainers), repository: entry.repository.name }),
      reviewText(entry, t),
      t('catalogue_reaches', { hosts: list(entry.hosts) }),
    ];
    const someones = someonesText(entry.repository, t);
    if (someones !== null) lines.splice(1, 0, someones);
    const description = say(entry.description, lang);
    if (description !== '') lines.unshift(description);
    if (entry.clash) lines.push(clashText(entry.clash, t));
    else if (entry.elsewhere !== null) lines.push(t('catalogue_elsewhere', { where: entry.elsewhere }));
    else if (entry.waiting !== null) {
      const added = addedLines(entry.waiting.added, t);
      const params = { installed: entry.installed.version, version: entry.waiting.version, added: added.join(' ') };
      lines.push(added.length > 0 ? t('catalogue_waits', params) : t('catalogue_waits_nothing', params));
    } else if (entry.installed !== null) lines.push(t('catalogue_installed', { version: entry.installed.version }));
    return lines;
  }

  /** What a refresh says of an update it put in place: it asked for nothing new, and whether it is still reviewed. */
  function updatedText(u, t = english()) {
    const line = t('catalogue_updated', { name: u.name, from: u.from, to: u.to });
    if (!u.unreviewed) return line;
    return `${line} ${u.wasReviewed ? t('catalogue_updated_unreviewed_was', { to: u.to, from: u.from }) : t('catalogue_updated_unreviewed', { to: u.to })}`;
  }

  /**
   * The package an instance admin uploads (Il Conto's ADR-0996), from a
   * copy's files: an uncompressed tar of adapter.json, adapter.js and
   * SHA256SUMS (nanotar's), in that order, with no owners or times, as Il
   * Conto's package builder writes it, and its two closing blocks.
   */
  function packageOf(files, libs) {
    const tar = libs.createTar(['adapter.json', 'adapter.js', 'SHA256SUMS'].map((name) => ({ name, data: libs.strToU8(files[name]) })), {
      attrs: { mode: '644', uid: 0, gid: 0, mtime: 0 },
    });
    const out = new Uint8Array(tar.length + 1024);
    out.set(tar);
    return out;
  }

  /** The page over `doc`, talking to the background through `api`; `lang` is the page's language (its words' and the entries' descriptions'). */
  function createPage(doc, api, lang = 'en', libs = null) {
    const $ = (id) => doc.getElementById(id);
    const make = (tag, props = {}) => Object.assign(doc.createElement(tag), props);
    const t = I18n.words(I18n.language(lang));
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      // The background's error, with its words' key and values when it has them: worded here.
      const error = new Error((answer && answer.error && answer.error.message) || t('catalogue_no_answer'));
      if (answer && answer.error && answer.error.word) Object.assign(error, { word: answer.error.word, params: answer.error.params });
      throw error;
    };
    /** An error, in the page's words. */
    const why = (error) => t.word(error);
    let pending = null;
    let copied = null;

    /** The page's one status region says `text` (`kind`: 'error', 'success' or ''). */
    function status(text, kind) {
      const el = $('be-status');
      el.textContent = text;
      el.className = `be-status ${kind}`;
    }
    const has = (id) => Boolean($(id));

    function button(text, label, onClick, className = 'be-link') {
      const b = make('button', { type: 'button', className, textContent: text });
      b.setAttribute('aria-label', label);
      b.addEventListener('click', onClick);
      return b;
    }

    function repositoryItem(repo) {
      const li = make('li', { className: 'be-adapter' });
      li.dataset.id = repo.id;
      li.append(
        make('div', { className: 'be-adapter-name', textContent: repo.name }),
        make('div', { className: 'be-adapter-meta', textContent: t('catalogue_repo_key', { url: repo.url, key: repo.keyId }) }),
      );
      // Someone's repository, its key's change, or its files that no longer verify (ADR-1182 decisions 5 and 6).
      if (!repo.official) li.appendChild(make('div', { className: 'be-adapter-meta', textContent: t('catalogue_repo_someones') }));
      if (repo.keyChange) li.appendChild(make('div', { className: 'be-adapter-meta', textContent: t('catalogue_key_changed', repo.keyChange) }));
      if (repo.broken) {
        li.appendChild(make('div', { className: 'be-adapter-meta be-trust', textContent: t('error_catalogue_key_changed') }));
        li.appendChild(button(t('catalogue_readd'), t('catalogue_readd_label', { name: repo.name }), () => readd(repo)));
      }
      li.append(
        button(t('catalogue_refresh'), t('catalogue_refresh_label', { name: repo.name }), () => refreshRepository(repo)),
        button(t('catalogue_remove'), t('catalogue_remove_label', { name: repo.name }), () => removeRepository(repo)),
      );
      return li;
    }

    /** "Add it again with a new key": the form holds its name and address; adding asks for the new key. */
    let readding = null;
    function readd(repo) {
      readding = repo;
      $('be-repo-name').value = repo.name;
      $('be-repo-url').value = repo.url;
      $('be-repo-key').value = '';
      $('be-repo-key').focus();
      status(t('catalogue_readd_note', { name: repo.name }), '');
      return repo;
    }

    function entryItem(entry) {
      const li = make('li', { className: 'be-adapter be-entry' });
      li.dataset.id = entry.id;
      li.dataset.repository = entry.repository.id;
      const name = make('div', { className: 'be-adapter-name' });
      // An icon is a data: URL of an image, shown in an img (an SVG runs no script there).
      if (entry.icon !== null && /^data:image\/(png|svg\+xml);base64,/.test(entry.icon)) {
        name.appendChild(make('img', { className: 'be-entry-icon', src: entry.icon, alt: '', width: 24, height: 24 }));
      }
      name.appendChild(make('span', { textContent: `${entry.name} ${entry.version}` }));
      for (const cap of entry.trust) name.appendChild(make('span', { className: 'be-trust', textContent: t('catalogue_trust_badge', { what: t(TRUST[cap]) }) }));
      li.appendChild(name);
      for (const line of entryLines(entry, lang, t)) li.appendChild(make('div', { className: 'be-adapter-meta', textContent: line }));
      if (entry.changes.length > 0) {
        const changes = make('details', { className: 'be-changes' });
        changes.appendChild(make('summary', { textContent: t('catalogue_changes') }));
        const ul = make('ul');
        for (const change of entry.changes) ul.appendChild(make('li', { textContent: `${change.version}: ${say(change.summary, lang)}` }));
        changes.appendChild(ul);
        li.appendChild(changes);
      }
      const row = make('div', { className: 'be-row' });
      if (entry.clash) {
        // Nothing to add: the id is another's.
      } else if (entry.installed === null || entry.waiting !== null) {
        const text = entry.waiting !== null ? t('catalogue_review_update') : t('catalogue_add');
        // A button, not a link: it opens the approval (the usability review of 2026-12-11).
        row.appendChild(button(text, t('catalogue_action_label', { action: text, name: entry.name }), () => review(entry), 'be-action-btn secondary'));
      }
      if (entry.source === 'adapter') row.appendChild(button(t('catalogue_copy'), t('catalogue_action_label', { action: t('catalogue_copy'), name: entry.name }), () => copy(entry)));
      li.appendChild(row);
      return li;
    }

    /** The repositories (Settings' part) and what they list (the developer pages' part), where the page has them. */
    async function refresh() {
      const repos = await ask({ action: 'catalogue-repositories' });
      if (has('be-repos')) {
        $('be-repos').replaceChildren(...repos.map(repositoryItem));
        $('be-repos-empty').hidden = repos.length > 0;
      }
      const entries = has('be-entries') ? await ask({ action: 'catalogue-entries' }) : [];
      if (has('be-entries')) {
        $('be-entries').replaceChildren(...entries.map(entryItem));
        $('be-entries-empty').hidden = entries.length > 0;
      }
      return { repos, entries };
    }

    async function addRepository() {
      const url = $('be-repo-url').value;
      let host;
      try {
        host = new URL(url).host;
      } catch {
        status(t('catalogue_repo_not_url'), 'error');
        return false;
      }
      const wanted = { origins: [`https://${host}/*`] };
      const granted = (await api.permissions.contains(wanted)) || (await api.permissions.request(wanted));
      if (!granted) {
        status(t('catalogue_repo_permission', { host }), 'error');
        return false;
      }
      let repo;
      try {
        repo = readding !== null && readding.url === new URL(url).href
          ? await ask({ action: 'catalogue-repository-readd', id: readding.id, publicKey: $('be-repo-key').value })
          : await ask({ action: 'catalogue-repository-add', name: $('be-repo-name').value, url, publicKey: $('be-repo-key').value });
        readding = null;
      } catch (error) {
        status(t('catalogue_not_added', { error: why(error) }), 'error');
        return false;
      }
      status(t('catalogue_repo_added', { name: repo.name }), 'success');
      await refreshRepository(repo);
      return true;
    }

    async function refreshRepository(repo) {
      try {
        const got = await ask({ action: 'catalogue-refresh', id: repo.id });
        const parts = [t.plural('catalogue_refreshed', got.entries, { name: repo.name })];
        for (const u of got.updated) parts.push(updatedText(u, t));
        if (got.problems.length > 0) parts.push(t('catalogue_left_out', { problems: got.problems.join('; ') }));
        status(parts.join(' '), got.problems.length > 0 ? 'error' : 'success');
      } catch (error) {
        status(t('catalogue_not_refreshed', { name: repo.name, error: why(error) }), 'error');
      }
      await refresh();
    }

    async function removeRepository(repo) {
      const { origins: release } = await ask({ action: 'catalogue-repository-remove', id: repo.id });
      // The browser's leave to reach its host goes back, unless the browser keeps it (a host the extension always reaches).
      if (release.length > 0) await api.permissions.remove({ origins: release }).catch(() => false);
      status(t('catalogue_repo_removed', { name: repo.name }), 'success');
      await refresh();
    }

    /**
     * The approval, a dialog over the list (the usability review of
     * 2026-12-11: next to what was pressed, not under the whole list): what
     * the entry may do, "Approve and add" and Cancel; Escape cancels.
     */
    function showApproval(said) {
      const box = $('be-approve');
      box.hidden = said === null;
      $('be-signin').hidden = true;
      if (said === null) {
        if (box.open) box.close();
        return;
      }
      $('be-approve-lines').replaceChildren(...said.lines.map((l) => make('li', { textContent: l })));
      $('be-approve-ok').textContent = said.button;
      if (typeof box.showModal === 'function' && !box.open) box.showModal();
    }

    async function review(entry) {
      copied = null;
      $('be-copy').hidden = true;
      try {
        pending = await ask({ action: 'catalogue-review', repository: entry.repository.id, id: entry.id });
      } catch (error) {
        pending = null;
        showApproval(null);
        status(t('catalogue_not_added', { error: why(error) }), 'error');
        return null;
      }
      showApproval(approval(pending, t));
      status('', '');
      return pending;
    }

    /** Asks the browser for the hosts in `hosts`, from the person's click. */
    async function allowed(hosts) {
      const wanted = { origins: origins(hosts) };
      return (await api.permissions.contains(wanted)) || api.permissions.request(wanted);
    }

    async function approve() {
      if (pending === null) return false;
      const seen = pending;
      if (!(await allowed(seen.hosts))) {
        status(t('catalogue_needs_reach', { name: seen.name, hosts: list(seen.hosts) }), 'error');
        return false;
      }
      try {
        await ask({
          action: 'catalogue-install',
          repository: seen.repository.id,
          id: seen.id,
          approved: { ...seen.approve, hosts: [...seen.hosts, ...seen.grants] },
          replace: seen.replaces !== null,
        });
      } catch (error) {
        status(t('catalogue_not_added', { error: why(error) }), 'error');
        return false;
      }
      pending = null;
      showApproval(null);
      const institution = seen.institutions[0];
      const done = { name: seen.name, version: seen.version, institution: institution.name };
      status(seen.update !== null ? t('catalogue_done_updated', done) : t('catalogue_done_added', done), 'success');
      const signIn = $('be-signin');
      signIn.textContent = t('catalogue_sign_in', { institution: institution.name });
      signIn.dataset.url = `https://${institution.domain}/`;
      signIn.hidden = false;
      await refresh();
      return true;
    }

    function cancel() {
      pending = null;
      showApproval(null);
      status('', '');
    }

    /** "Copy as a new adapter": the copy's files, and what adding it locally lets it do. */
    async function copy(entry) {
      pending = null;
      showApproval(null);
      try {
        copied = await ask({ action: 'catalogue-copy', repository: entry.repository.id, id: entry.id });
        copied.review = await ask({ action: 'adapter-review', manifest: copied.manifest });
      } catch (error) {
        copied = null;
        $('be-copy').hidden = true;
        status(t('catalogue_not_copied', { error: why(error) }), 'error');
        return null;
      }
      const r = copied.review;
      const lines = [
        t('catalogue_copy_intro', { name: r.name, version: r.version, id: copied.id, from: entry.name, from_version: entry.version }),
        t('catalogue_reach_only', { hosts: list(r.hosts) }),
        ...r.third_parties.map((p) => partyText(entry, { domain: p.host, purpose: p.purpose, may: p.may }, t)),
        ...knownLines(r.known, r.stores, t),
        r.writes.length > 0 ? t('catalogue_may_send', { writes: r.writes.map((w) => writeText(w, t)).join('; ') }) : t('catalogue_sends_nothing'),
        ...r.trust.map((cap) => t('catalogue_needs_trust', { what: t(TRUST[cap]) })),
      ];
      if (r.update !== null) lines.unshift(t('catalogue_copy_replaces', { version: r.update.version }));
      $('be-copy-lines').replaceChildren(...lines.map((l) => make('li', { textContent: l })));
      $('be-copy').hidden = false;
      status('', '');
      return copied;
    }

    async function addCopy() {
      if (copied === null) return false;
      const { review: r } = copied;
      if (!(await allowed(r.hosts))) {
        status(t('catalogue_copy_needs_reach', { hosts: list(r.hosts) }), 'error');
        return false;
      }
      try {
        await ask({ action: 'adapter-install', manifest: copied.manifest, source: copied.source, json: copied.files['adapter.json'], approved: [...r.hosts, ...r.grants] });
      } catch (error) {
        status(t('catalogue_not_added', { error: why(error) }), 'error');
        return false;
      }
      status(t('catalogue_copy_added', { id: copied.id }), 'success');
      return true;
    }

    /** The copy's folder as a zip (fflate's), with its package, saved through a download link. */
    function saveCopy() {
      if (copied === null) return null;
      const files = {};
      for (const [name, text] of Object.entries(copied.files)) files[`${copied.folder}/${name}`] = libs.strToU8(text);
      files[`${copied.folder}/${copied.package}`] = packageOf(copied.files, libs);
      const zip = libs.zipSync(files, { level: 6 });
      const url = root.URL.createObjectURL(new root.Blob([zip], { type: 'application/zip' }));
      const link = make('a', { href: url, download: `${copied.folder}.zip` });
      doc.body.appendChild(link);
      link.click();
      link.remove();
      root.setTimeout(() => root.URL.revokeObjectURL(url), 60_000);
      return zip;
    }

    /**
     * "Review" from the popup, the side panel or Details (Design C): entry
     * `id` of repository `repository`'s approval opened, scrolled to and its
     * button focused. Answers the review, or null when that entry isn't
     * listed (or waits no more): then the list is shown as it is.
     */
    async function openReview(repository, id) {
      const { entries } = await refresh();
      const entry = entries.find((e) => e.id === id && e.repository.id === repository);
      if (entry === undefined) return null;
      const got = await review(entry);
      if (got === null) return null;
      const box = $('be-approve');
      if (typeof box.scrollIntoView === 'function') box.scrollIntoView({ block: 'start' });
      $('be-approve-ok').focus();
      return got;
    }

    if (has('be-repo-add')) $('be-repo-add').addEventListener('click', () => addRepository());
    if (has('be-entries')) {
      $('be-approve-ok').addEventListener('click', () => approve());
      $('be-approve-cancel').addEventListener('click', () => cancel());
      // Escape closes the dialog: the approval is cancelled.
      $('be-approve').addEventListener('cancel', () => cancel());
      $('be-signin').addEventListener('click', () => api.tabs.create({ url: $('be-signin').dataset.url }));
      $('be-copy-add').addEventListener('click', () => addCopy());
      $('be-copy-save').addEventListener('click', () => saveCopy());
    }
    return { refresh, openReview, addRepository, readd, refreshRepository, removeRepository, review, approve, cancel, copy, addCopy, saveCopy };
  }

  let root = globalThis;

  function start(at) {
    root = at;
    // The entries' own words in the browser's language when they have it; the page's in its table's, else English.
    const lang = String(at.navigator.language || 'en').split('-')[0];
    I18n.localize(at.document, I18n.language(lang));
    const page = createPage(at.document, at.browser || at.chrome, lang, at.IlContoLibs);
    at.IlContoCataloguePage = page;
    const query = new URLSearchParams((at.location && at.location.search) || '');
    page.ready = query.has('review') ? page.openReview(query.get('repository'), query.get('review')) : page.refresh();
  }

  return { TRUST, OUTPUTS, KNOWN_BLOCKED, KNOWN_WRITES, knownLines, reviewText, someonesText, clashText, addedLines, approval, entryLines, updatedText, packageOf, createPage, start, setRoot: (r) => { root = r; } };
});
