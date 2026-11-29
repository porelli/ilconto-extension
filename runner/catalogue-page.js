// Il Conto extension: the catalogue page (stream X-6; Il Conto's ADR-0996).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The same entries and pages as the app's catalogue: browse what the
// person's signed repositories list (code adapters and recipes, one kind of
// entry: the institution and its logo, countries, what it fetches, who
// maintains it, the version, the permissions with the strongest flagged, the
// review state and the changes per version), add one (pick it, approve in
// plain text what it may reach and do, allow the browser to reach its
// domains, then sign in to the institution), approve an update that asks
// for more, and "Copy as a new adapter" (a local, unreviewed copy: added to
// the extension once approved, and its files and package saved as a zip).
// The checks are the background's (runner/catalogue.js); this page shows
// and asks.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, () => {
  'use strict';

  const TRUST = { page_script: 'runs code in the page', capture_header: 'reads headers the page sends' };
  const CAPABILITY = { ...TRUST, read_storage: "reads the page's storage", download: 'downloads files', pdf: 'reads the PDF statements this run saved; makes no request' };
  const OUTPUTS = {
    accounts: 'accounts',
    transactions: 'transactions',
    balances: 'balances',
    investments: 'investments',
    statements: 'statements',
    receipts: 'receipts',
    grants: 'equity grants',
  };

  const list = (items) => items.join(', ');
  /** What the approval says above the known blocked hosts (ADR-1011). */
  const KNOWN_BLOCKED = "Hosts the site's pages are known to load that it doesn't need, each with its note. They stay blocked: listing them allows nothing.";
  /** What the approval says above the known page writes (ADR-1011's amendment of 2026-11-27). */
  const KNOWN_WRITES = "Writes the site's pages are known to send on their own that it doesn't need, each with its note. They stay blocked, and don't stop a run: listing them allows nothing.";
  const callsText = (w) => (Array.isArray(w.aura_actions) ? ` (only the Aura actions ${w.aura_actions.join(', ')})`
    : Array.isArray(w.server_actions) ? ` (only the server actions ${w.server_actions.join(', ')})` : '');
  const writeText = (w) => `${w.method} ${w.url}${w.graphql ? ' (GraphQL queries only)' : ''}${w.refresh ? ' (token refresh)' : ''}${callsText(w)}`;
  const origins = (hosts) => hosts.map((h) => `https://${h}/*`);
  /** The page's language, for an entry's description and changes. */
  const say = (text, lang) => (text && Object.prototype.hasOwnProperty.call(text, lang) ? text[lang] : text && text.en) || '';

  /** A third party's grants (ADR-1002 decision 31) as words: "scripts", "style sheets and fonts", ... */
  const MAY_WORDS = { scripts: 'scripts', styles: 'style sheets', fonts: 'fonts', reads: 'reads' };
  const mayList = (may) => {
    const words = ['scripts', 'styles', 'fonts', 'reads'].filter((m) => may.includes(m)).map((m) => MAY_WORDS[m]);
    return words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  };

  /**
   * A third party, as the approval says it (ADR-1002 decision 31): whose it
   * isn't, why the adapter allows it, and what the page may load from it.
   */
  function partyText(review, party) {
    const may = `its ${mayList(party.may)} (GET only)`;
    return `${party.domain} isn't ${review.institutions[0].name}'s. Allowed by the adapter: ${party.purpose}. During a run the page may load ${may} from it; nothing else, no frame, no write.`;
  }

  /** An entry's review state, in words. */
  function reviewText(entry) {
    if (entry.source === 'recipe') return "A recipe: data only, run on Il Conto's recipe engine";
    if (entry.review.state === 'reviewed') return `Reviewed by ${list(entry.review.reviewers)}`;
    return 'Unreviewed: nobody has reviewed this version';
  }

  /** What an update adds (catalogue.widened's), as plain lines; none when it adds nothing. */
  function addedLines(added) {
    const lines = [];
    if (added.hosts.length > 0) lines.push(`It adds domains: ${list(added.hosts)}.`);
    for (const cap of added.capabilities) lines.push(`It now ${CAPABILITY[cap]}${TRUST[cap] ? ': this needs your trust' : ''}.`);
    if (added.storage.length > 0) lines.push(`It reads more of the page's storage: ${list(added.storage)}.`);
    if (added.headers.length > 0) lines.push(`It reads more headers: ${list(added.headers)}.`);
    if (added.captureHosts.length > 0) lines.push(`It reads headers sent to more hosts: ${list(added.captureHosts)}.`);
    if ((added.capturePaths || []).length > 0) lines.push(`It reads headers sent under more addresses: ${list(added.capturePaths)}.`);
    if ((added.fileTypes || []).length > 0) lines.push(`It saves more kinds of file from the site's answers: ${list(added.fileTypes)}.`);
    if ((added.fileSize || []).length > 0) lines.push(`It saves larger files from the site's answers, up to ${added.fileSize[0]} bytes.`);
    if (added.writes.length > 0) lines.push(`It may send more: ${added.writes.join('; ')}.`);
    if (added.thirdParties.length > 0) lines.push(`It lets the page load more from third parties: ${list(added.thirdParties)}.`);
    return lines;
  }

  /**
   * What the person approves before an entry is added or updated (the
   * background's `catalogue-review`), as plain lines, and the button.
   */
  function approval(review) {
    const lines = [];
    if (review.replaces !== null) lines.push(`It replaces ${review.replaces}.`);
    if (review.update !== null) {
      lines.push(`This updates ${review.name} ${review.update.version} to ${review.version}.`);
      const added = addedLines(review.update.added);
      lines.push(...(added.length > 0 ? ['It asks for more, which needs your approval:', ...added] : ['It asks for nothing new.']));
    }
    lines.push(`${review.name} ${review.version}, from ${review.repository.name}. ${reviewText(review)}.`);
    lines.push(`It may reach only: ${list(review.hosts)}.`);
    for (const said of review.host_purposes || []) lines.push(`${said.host}: ${said.purpose}.`);
    for (const party of review.third_parties) lines.push(partyText(review, party));
    if ((review.known_blocked || []).length > 0) {
      lines.push(KNOWN_BLOCKED);
      for (const k of review.known_blocked) lines.push(`${k.host}: ${k.note}`);
    }
    if ((review.known_page_writes || []).length > 0) {
      lines.push(KNOWN_WRITES);
      for (const k of review.known_page_writes) lines.push(`${k.method} ${k.url}: ${k.note}`);
    }
    lines.push(review.writes.length > 0 ? `It may send: ${review.writes.map(writeText).join('; ')}.` : 'It sends nothing: it only reads.');
    for (const cap of review.trust) lines.push(`It ${TRUST[cap]}: this needs your trust.`);
    if (review.capture !== null) lines.push(`It reads the headers ${list(review.capture.headers)} sent to ${list(review.capture.hosts)}.`);
    if (review.storage.length > 0) lines.push(`It reads the page's storage: ${list(review.storage)}.`);
    if (review.reads.includes('download')) lines.push('It downloads files from those domains.');
    if (review.reads.includes('pdf')) lines.push(`It ${CAPABILITY.pdf}.`);
    if (review.source === 'adapter') lines.push('It runs as a user script, held to those domains.');
    return { lines, button: review.update !== null ? 'Approve and update' : 'Approve and add' };
  }

  /** The lines of an entry in the list: what it is, fetches and reaches, who keeps it, and its state here. */
  function entryLines(entry, lang) {
    const where = entry.countries.length > 0 ? ` (${list(entry.countries)})` : '';
    const lines = [
      `${entry.source === 'adapter' ? 'Code adapter' : 'Recipe'} for ${list(entry.institutions.map((i) => i.name))}${where}`,
      `Fetches ${list(entry.outputs.map((o) => OUTPUTS[o] || o))}`,
      `Maintained by ${list(entry.maintainers)} · from ${entry.repository.name}`,
      reviewText(entry),
      `Reaches only ${list(entry.hosts)}`,
    ];
    const description = say(entry.description, lang);
    if (description !== '') lines.unshift(description);
    if (entry.elsewhere !== null) lines.push(`Already added from ${entry.elsewhere}`);
    else if (entry.waiting !== null) {
      const added = addedLines(entry.waiting.added);
      lines.push(`Added, version ${entry.installed.version}. Version ${entry.waiting.version} waits for your approval${added.length > 0 ? `: ${added.join(' ')}` : '.'}`);
    } else if (entry.installed !== null) lines.push(`Added, version ${entry.installed.version}`);
    return lines;
  }

  /** What a refresh says of an update it put in place: it asked for nothing new, and whether it is still reviewed. */
  function updatedText(u) {
    const line = `Updated ${u.name} from ${u.from} to ${u.to}: it asks for nothing new.`;
    if (!u.unreviewed) return line;
    return `${line} Nobody has reviewed ${u.to}${u.wasReviewed ? `, unlike ${u.from}` : ''}: it runs unreviewed now.`;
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

  /** The page over `doc`, talking to the background through `api`; `lang` is the page's language. */
  function createPage(doc, api, lang = 'en', libs = null) {
    const $ = (id) => doc.getElementById(id);
    const make = (tag, props = {}) => Object.assign(doc.createElement(tag), props);
    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      throw new Error((answer && answer.error && answer.error.message) || "the extension didn't answer");
    };
    let pending = null;
    let copied = null;

    function status(id, text, kind) {
      const el = $(id);
      el.textContent = text;
      el.className = `be-status ${kind}`;
      el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    }

    function button(text, label, onClick) {
      const b = make('button', { type: 'button', className: 'be-link', textContent: text });
      b.setAttribute('aria-label', label);
      b.addEventListener('click', onClick);
      return b;
    }

    function repositoryItem(repo) {
      const li = make('li', { className: 'be-adapter' });
      li.dataset.id = repo.id;
      li.append(
        make('div', { className: 'be-adapter-name', textContent: repo.name }),
        make('div', { className: 'be-adapter-meta', textContent: `${repo.url} · key ${repo.keyId}` }),
        button('Refresh', `Refresh ${repo.name}`, () => refreshRepository(repo)),
        button('Remove', `Remove ${repo.name}`, () => removeRepository(repo)),
      );
      return li;
    }

    function entryItem(entry) {
      const li = make('li', { className: 'be-adapter be-entry' });
      li.dataset.id = entry.id;
      li.dataset.repository = entry.repository.id;
      const name = make('div', { className: 'be-adapter-name' });
      // A logo is a data: URL of an image, shown in an img (an SVG runs no script there).
      if (entry.logo !== null && /^data:image\/(png|webp|svg\+xml);base64,/.test(entry.logo)) {
        name.appendChild(make('img', { className: 'be-entry-logo', src: entry.logo, alt: '', width: 24, height: 24 }));
      }
      name.appendChild(make('span', { textContent: `${entry.name} ${entry.version}` }));
      for (const cap of entry.trust) name.appendChild(make('span', { className: 'be-trust', textContent: `${TRUST[cap]}: needs trust` }));
      li.appendChild(name);
      for (const line of entryLines(entry, lang)) li.appendChild(make('div', { className: 'be-adapter-meta', textContent: line }));
      if (entry.changes.length > 0) {
        const changes = make('details', { className: 'be-changes' });
        changes.appendChild(make('summary', { textContent: 'Changes per version' }));
        const ul = make('ul');
        for (const change of entry.changes) ul.appendChild(make('li', { textContent: `${change.version}: ${say(change.summary, lang)}` }));
        changes.appendChild(ul);
        li.appendChild(changes);
      }
      const row = make('div', { className: 'be-row' });
      if (entry.installed === null || entry.waiting !== null) {
        const text = entry.waiting !== null ? 'Review the update' : 'Add';
        row.appendChild(button(text, `${text}: ${entry.name}`, () => review(entry)));
      }
      if (entry.source === 'adapter') row.appendChild(button('Copy as a new adapter', `Copy ${entry.name} as a new adapter`, () => copy(entry)));
      li.appendChild(row);
      return li;
    }

    async function refresh() {
      const repos = await ask({ action: 'catalogue-repositories' });
      $('be-repos').replaceChildren(...repos.map(repositoryItem));
      $('be-repos-empty').hidden = repos.length > 0;
      const entries = await ask({ action: 'catalogue-entries' });
      $('be-entries').replaceChildren(...entries.map(entryItem));
      $('be-entries-empty').hidden = entries.length > 0;
      return { repos, entries };
    }

    async function addRepository() {
      const url = $('be-repo-url').value;
      let host;
      try {
        host = new URL(url).host;
      } catch {
        status('be-repo-status', 'Not added: the address is not a URL.', 'error');
        return false;
      }
      const wanted = { origins: [`https://${host}/*`] };
      const granted = (await api.permissions.contains(wanted)) || (await api.permissions.request(wanted));
      if (!granted) {
        status('be-repo-status', `The extension needs to reach ${host} to read the repository: allow it to add the repository.`, 'error');
        return false;
      }
      let repo;
      try {
        repo = await ask({ action: 'catalogue-repository-add', name: $('be-repo-name').value, url, publicKey: $('be-repo-key').value });
      } catch (error) {
        status('be-repo-status', `Not added: ${error.message}`, 'error');
        return false;
      }
      status('be-repo-status', `Added ${repo.name}.`, 'success');
      await refreshRepository(repo);
      return true;
    }

    async function refreshRepository(repo) {
      try {
        const got = await ask({ action: 'catalogue-refresh', id: repo.id });
        const parts = [`${repo.name}: ${got.entries} ${got.entries === 1 ? 'entry' : 'entries'}, the signature checked.`];
        for (const u of got.updated) parts.push(updatedText(u));
        if (got.problems.length > 0) parts.push(`Left out: ${got.problems.join('; ')}.`);
        status('be-repo-status', parts.join(' '), got.problems.length > 0 ? 'error' : 'success');
      } catch (error) {
        status('be-repo-status', `${repo.name} wasn't refreshed: ${error.message}`, 'error');
      }
      await refresh();
    }

    async function removeRepository(repo) {
      const { origins: release } = await ask({ action: 'catalogue-repository-remove', id: repo.id });
      // The browser's leave to reach its host goes back, unless the browser keeps it (a host the extension always reaches).
      if (release.length > 0) await api.permissions.remove({ origins: release }).catch(() => false);
      status('be-repo-status', `Removed ${repo.name}. What you added from it stays, at the version you approved.`, 'success');
      await refresh();
    }

    function showApproval(said) {
      const box = $('be-approve');
      box.hidden = said === null;
      $('be-signin').hidden = true;
      if (said === null) return;
      $('be-approve-lines').replaceChildren(...said.lines.map((l) => make('li', { textContent: l })));
      $('be-approve-ok').textContent = said.button;
    }

    async function review(entry) {
      copied = null;
      $('be-copy').hidden = true;
      try {
        pending = await ask({ action: 'catalogue-review', repository: entry.repository.id, id: entry.id });
      } catch (error) {
        pending = null;
        showApproval(null);
        status('be-approve-status', `Not added: ${error.message}`, 'error');
        return null;
      }
      showApproval(approval(pending));
      status('be-approve-status', '', '');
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
        status('be-approve-status', `${seen.name} needs to reach ${list(seen.hosts)}: allow it to add it.`, 'error');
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
        status('be-approve-status', `Not added: ${error.message}`, 'error');
        return false;
      }
      pending = null;
      showApproval(null);
      const institution = seen.institutions[0];
      status('be-approve-status', `${seen.update !== null ? 'Updated' : 'Added'} ${seen.name} ${seen.version}. Sign in to ${institution.name} to use it.`, 'success');
      const signIn = $('be-signin');
      signIn.textContent = `Sign in to ${institution.name}`;
      signIn.dataset.url = `https://${institution.domain}/`;
      signIn.hidden = false;
      await refresh();
      return true;
    }

    function cancel() {
      pending = null;
      showApproval(null);
      status('be-approve-status', '', '');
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
        status('be-approve-status', `Not copied: ${error.message}`, 'error');
        return null;
      }
      const r = copied.review;
      const lines = [
        `${r.name} ${r.version}, id ${copied.id}: a local, unreviewed adapter of yours, made from ${entry.name} ${entry.version}.`,
        `It may reach only: ${list(r.hosts)}.`,
        ...r.third_parties.map((p) => partyText(entry, { domain: p.host, purpose: p.purpose, may: p.may })),
        r.writes.length > 0 ? `It may send: ${r.writes.map(writeText).join('; ')}.` : 'It sends nothing: it only reads.',
        ...r.trust.map((cap) => `It ${TRUST[cap]}: this needs your trust.`),
      ];
      if (r.update !== null) lines.unshift(`It replaces your copy ${r.update.version}.`);
      $('be-copy-lines').replaceChildren(...lines.map((l) => make('li', { textContent: l })));
      $('be-copy').hidden = false;
      status('be-approve-status', '', '');
      return copied;
    }

    async function addCopy() {
      if (copied === null) return false;
      const { review: r } = copied;
      if (!(await allowed(r.hosts))) {
        status('be-approve-status', `The copy needs to reach ${list(r.hosts)}: allow it to add it.`, 'error');
        return false;
      }
      try {
        await ask({ action: 'adapter-install', manifest: copied.manifest, source: copied.source, json: copied.files['adapter.json'], approved: [...r.hosts, ...r.grants] });
      } catch (error) {
        status('be-approve-status', `Not added: ${error.message}`, 'error');
        return false;
      }
      status('be-approve-status', `Added ${copied.id}, local and unreviewed: find it on the Adapters page.`, 'success');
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

    $('be-repo-add').addEventListener('click', () => addRepository());
    $('be-approve-ok').addEventListener('click', () => approve());
    $('be-approve-cancel').addEventListener('click', () => cancel());
    $('be-signin').addEventListener('click', () => api.tabs.create({ url: $('be-signin').dataset.url }));
    $('be-copy-add').addEventListener('click', () => addCopy());
    $('be-copy-save').addEventListener('click', () => saveCopy());
    return { refresh, addRepository, refreshRepository, removeRepository, review, approve, cancel, copy, addCopy, saveCopy };
  }

  let root = globalThis;

  function start(at) {
    root = at;
    const lang = String(at.navigator.language || 'en').split('-')[0];
    const page = createPage(at.document, at.browser || at.chrome, lang, at.IlContoLibs);
    at.IlContoCataloguePage = page;
    page.refresh();
  }

  return { TRUST, OUTPUTS, KNOWN_BLOCKED, KNOWN_WRITES, reviewText, addedLines, approval, entryLines, updatedText, packageOf, createPage, start, setRoot: (r) => { root = r; } };
});
