// Il Conto extension: one adapter's Details page (ADR-1002, decision 15;
// the user's request of 2026-11-25).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `runner/adapter-details.html?id=<id>`, for a bundled adapter, one added
// from the catalogue (a code adapter or a recipe) or a local one, opened from
// the adapters page ("Details") and from a run's domains (the adapter's
// name). It says, as installed:
// - who: its name, id, version, maintainer, licence, countries and
//   institutions, where it came from and how far it was reviewed, and the
//   SHA-256 of its adapter.js and adapter.json, to compare with the
//   catalogue's signed entry or the repository's files;
// - the domains it may reach, each with the reason the manifest gives (the
//   host's own purpose, ADR-1009, else a declared third party's:
//   runner/activity.js's `purposeOf`), the institution's own marked as such
//   (with the host's purpose when it has one);
// - the hosts its institutions' pages are known to load that it doesn't
//   need, each with its note (ADR-1011's `known_blocked`), which stay
//   blocked;
// - its writes, and that everything else that writes is blocked;
// - its capabilities, each in a plain sentence, those that need trust
//   flagged as the catalogue flags them;
// - what it produces;
// - its code, read-only, with line numbers and a Copy button: shown as text,
//   never run here;
// - its last run's domains (runner/activity-ui.js) and the last run's notice;
// - when it is one of the person's export sources, when each last reached
//   Il Conto and files, with "Export everything again" (ADR-1052): once the
//   person confirms, the source's last exports are forgotten, so its next
//   export sends its whole history.
// Everything comes from the background (`adapter-details`), which reads the
// extension's own files and storage; the digests are made here, with the
// browser's Web Crypto. Nothing loads from the network, nothing is looked up.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, () => {
  'use strict';

  /** Where the background keeps the last run's notice (runner/background.js's NOTICE). */
  const NOTICE = 'ilconto.notice';
  /** What the page says of a run that hasn't happened. */
  const NOT_RUN = 'It has not run in this browser yet.';
  /** What each output is, in words. */
  const OUTPUTS = {
    accounts: 'Accounts: their names, kinds and balances, as the site shows them',
    transactions: 'Transactions',
    investments: 'Investments: holdings and their values',
    receipts: 'Store receipts, line by line',
    balances: 'Balances',
    statements: 'Statements, as the files the site offers',
    grants: 'Equity grants and their vesting',
  };
  /** The line under the writes. */
  const BLOCKED = 'Everything else that writes is blocked: any other method or address, a method override and a GraphQL mutation. A blocked write ends the run.';

  const list = (items) => items.join(', ');
  const has = (object, key) => object !== null && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key);

  /** Where the adapter came from and how far it was reviewed, in a sentence. */
  function originText(details) {
    const { origin, kept } = details;
    if (origin === 'bundled') return 'Shipped with the extension (bundled): its code is part of this release of the extension.';
    if (origin === 'local') return 'Local, unreviewed: you added it from its files. It runs as a user script, held to its domains.';
    const from = kept.catalogue;
    const where = `the catalogue repository ${from.name} (${from.url})`;
    if (origin === 'recipe') return `A recipe from ${where}: data, run on Il Conto's recipe engine.`;
    const review = kept.review === 'reviewed' ? `reviewed by ${list(kept.reviewers)}` : 'unreviewed';
    return `From ${where}, ${review}. It runs as a user script, held to its domains.`;
  }

  /** The "who" rows: [term, description]. */
  function who(details) {
    const m = details.manifest;
    const rows = [
      ['Name', m.name],
      ['Id', details.id],
      ['Version', m.version],
      ['Maintainer', m.maintainer.name],
      ['Licence', m.license || 'Not given'],
      ['Countries', (m.countries || []).length > 0 ? list(m.countries) : 'Not given'],
      ['Institutions', list(m.institutions.map((i) => `${i.name} (${i.domain})`))],
      ['Where it came from', originText(details)],
    ];
    if (details.kept !== null) rows.push(['Added', details.kept.added]);
    return rows;
  }

  /**
   * The domains it may reach (`hosts`), each with its reason; and the
   * institutions' own domains. `activity` is runner/activity.js.
   */
  function domains(details, activity) {
    const m = details.manifest;
    const record = { institutions: m.institutions, third_parties: m.third_parties || [], host_purposes: activity.hostPurposes(m) };
    const hosts = m.hosts.map((entry) => {
      const host = activity.hostName(entry);
      const domain = activity.domainOf(host);
      const institution = m.institutions.find((i) => activity.under(domain, i.domain));
      // The entry's own purpose (a `*.` entry's, not its bare domain's).
      const purpose = activity.purposeOf(record, host);
      const own = institution === undefined ? null : `${institution.name}'s own site`;
      const reason = own !== null
        ? { kind: 'institution', text: purpose === null ? own : `${own}: ${purpose}` }
        : purpose !== null ? { kind: 'purpose', text: purpose } : { kind: 'none', text: 'The manifest gives no reason for it.' };
      return { host, reason, scope: host.startsWith('*.') ? `Any host under ${domain}.` : null };
    });
    const institutions = m.institutions.map((i) => `${i.domain} is ${i.name}'s own domain: the hosts under it are marked "${i.name}'s own site".`);
    return { hosts, institutions };
  }

  /** What the page says of the third parties, above their list (ADR-1002 decision 31). */
  const PARTIES = "Hosts outside its institutions' domains that the site can't run without, each with why. During a run the page may load from each only what it says, by GET: never a frame or a write.";

  /** What a third party may let the page load, in words. */
  /** A third party's grants (ADR-1002 decision 31) as words: "scripts", "style sheets and fonts", ... */
  const MAY_WORDS = { scripts: 'scripts', styles: 'style sheets', fonts: 'fonts', reads: 'reads (fetch, XHR)' };
  const mayList = (may) => {
    const words = ['scripts', 'styles', 'fonts', 'reads'].filter((m) => may.includes(m)).map((m) => MAY_WORDS[m]);
    return words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  };
  const mayText = (may) => `Its ${mayList(may)} only.`;

  /**
   * The third parties the site can't run without (ADR-1002 decision 31):
   * [{host, text, may, scope}] ("Allowed by the adapter: <purpose>"), and
   * the line when it lists none.
   */
  function parties(manifest) {
    const listed = (manifest.third_parties || []).map((t) => {
      const may = Array.isArray(t.may) ? t.may : ['scripts'];
      return { host: t.domain, text: `Allowed by the adapter: ${t.purpose}`, may: mayText(may), scope: t.domain.startsWith('*.') ? `Any host under ${t.domain.slice(2)}.` : null };
    });
    return { text: PARTIES, parties: listed, none: listed.length === 0 ? 'It names none: every host outside its domains stays blocked, but its institutions\' own files.' : null };
  }

  /** What the page says of the known blocked hosts, above their list. */
  const KNOWN = "Hosts its institutions' pages are known to load that it doesn't need, each with the adapter's note. They stay blocked: listing them allows nothing.";

  /**
   * The known blocked hosts (ADR-1011): [{host, note}] as the manifest
   * gives them, the note as written, and the line when it lists none.
   */
  function known(manifest) {
    const hosts = (manifest.known_blocked || []).map((k) => ({ host: k.host, note: k.note }));
    return { text: KNOWN, hosts, none: hosts.length === 0 ? "It names none: a blocked host's run says only that it isn't one of the adapter's domains." : null };
  }

  /** What the page says of the known page writes, above their list. */
  const KNOWN_WRITES = "Writes its institutions' pages are known to send on their own that it doesn't need, each with the adapter's note. They stay blocked, and don't stop a run: listing them allows nothing.";

  /**
   * The known page writes (ADR-1011's amendment of 2026-11-27): [{method,
   * url, note}] as the manifest gives them, and the line when it lists none.
   */
  function knownWrites(manifest) {
    const writes = (manifest.known_page_writes || []).map((k) => ({ method: k.method, url: k.url, note: k.note }));
    return { text: KNOWN_WRITES, writes, none: writes.length === 0 ? 'It names none: a write the page sends that it doesn\'t declare stops its run.' : null };
  }

  /** A write's `{name}` path segments (ADR-1009), as written. */
  const placeholdersOf = (url) => (String(url).match(/\{[a-z][a-z0-9_]*\}/g) || []);

  /** A declared write, in words: method, address, and what it is held to. */
  function writeText(w) {
    const held = [];
    const slots = placeholdersOf(w.url);
    if (slots.length > 0) held.push(`${list(slots)} ${slots.length === 1 ? 'is' : 'are each'} one part of the address, of letters, digits and . _ ~ - only`);
    if (w.graphql === true) held.push('GraphQL queries only, no mutation');
    if (Array.isArray(w.operations) && w.operations.length > 0) held.push(`operations ${list(w.operations)}`);
    if (Array.isArray(w.aura_actions)) held.push(`only the Aura actions ${list(w.aura_actions)}`);
    if (Array.isArray(w.server_actions)) held.push(`only the server actions ${list(w.server_actions)}`);
    if (w.refresh === true) held.push("the site's own token refresh");
    return `${w.method} ${w.url}${held.length > 0 ? ` (${held.join('; ')})` : ''}`;
  }

  /** What Chrome can't hold a narrowed write to, said once under the writes. */
  const NARROWED = "Chrome can't see a request's body or headers: there, the page's own requests to a write limited to named actions are held to its address only (Firefox and the adapter's own requests are held to the actions).";

  /** Its writes, and the line saying the rest is blocked. */
  function writes(manifest) {
    const declared = manifest.writes || [];
    const narrowed = declared.some((w) => Array.isArray(w.aura_actions) || Array.isArray(w.server_actions));
    return {
      lines: declared.length > 0 ? declared.map(writeText) : ['It declares no write: it only reads (GET, HEAD and OPTIONS).'],
      blocked: narrowed ? `${BLOCKED} ${NARROWED}` : BLOCKED,
    };
  }

  /**
   * Its capabilities, each with a plain sentence of what it lets the
   * adapter do and why it matters: [{id, name, text, trust}].
   */
  function capabilities(manifest) {
    const caps = manifest.capabilities || {};
    const out = [];
    if (caps.page_script) {
      out.push({
        id: 'page_script',
        name: 'Runs code in the page',
        text: "It runs code inside the bank's page, for keys and tokens the page holds in memory. Needs trust: the guard can't see what it does inside the page.",
        trust: true,
      });
    }
    if (caps.capture_header) {
      const { headers, hosts, paths } = caps.capture_header;
      const apart = Array.isArray(paths) && paths.length > 0 ? `, each kept apart for the addresses under ${list(paths)}` : '';
      out.push({
        id: 'capture_header',
        name: 'Reads headers the page sends',
        text: `It reads the headers ${list(headers)} that the page itself sends to ${list(hosts)}${apart}. Needs trust: such headers often hold your session, so it can make requests as you there, held to its domains and writes.`,
        trust: true,
      });
    }
    if (caps.read_storage) {
      out.push({
        id: 'read_storage',
        name: "Reads the page's storage",
        text: `It reads these keys of the page's storage: ${list(caps.read_storage.keys)}. They may hold your session's tokens.`,
        trust: false,
      });
    }
    if (caps.download) {
      out.push({ id: 'download', name: 'Downloads files', text: 'It downloads files the site offers, such as statements, from its domains.', trust: false });
    }
    if (caps.download && caps.download_bytes) {
      const { media_types: types, max_bytes: max } = caps.download_bytes;
      const size = max >= 1024 * 1024 ? `${Math.floor(max / (1024 * 1024))} MiB` : `${Math.ceil(max / 1024)} KiB`;
      out.push({
        id: 'download_bytes',
        name: 'Saves files from what the site answers',
        text: `It saves files the site sends inside its answers, such as statements sent as JSON: ${list(types)}, up to ${size} each. Never a token it read.`,
        trust: false,
      });
    }
    if (caps.pdf) {
      out.push({
        id: 'pdf',
        name: 'Reads PDF statements',
        text: "It reads the PDF statements this run saved; makes no request. Their text only, as lines or positioned cells: never a file it didn't save, and no images (no OCR).",
        trust: false,
      });
    }
    if (out.length === 0) {
      out.push({ id: 'none', name: 'Nothing more', text: "It asks for no capability beyond reading the site's pages and their APIs.", trust: false });
    }
    return out;
  }

  /** What it produces, in words. */
  const outputs = (manifest) => manifest.outputs.map((o) => (has(OUTPUTS, o) ? OUTPUTS[o] : o));

  /**
   * `text` as its lines, each with its own line end: joined, they are
   * `text` again (a last line end makes no empty line).
   */
  function codeLines(text) {
    const lines = text.split('\n').map((l) => `${l}\n`);
    const last = lines.pop();
    if (last !== '\n') lines.push(last.slice(0, -1));
    return lines;
  }

  /** `text`'s SHA-256 (as UTF-8), in hex, by `subtle` (Web Crypto). */
  async function sha256(text, subtle) {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * The digests the page shows, made from what is installed: adapter.js
   * (a recipe's recipe as shown), adapter.json, and for one from the
   * catalogue its pack's in the signed index. Each: {id, label, sha256,
   * note, match} (match: whether it is the catalogue's, or null).
   */
  async function checksums(details, subtle) {
    const { origin, kept, code, json } = details;
    const out = [];
    const signed = kept !== null && kept.catalogue !== null ? kept.catalogue : null;
    const codeSum = await sha256(code.text, subtle);
    if (code.kind === 'recipe') {
      out.push({ id: 'code', label: 'The recipe, as shown', sha256: codeSum, note: 'The recipe as JSON with two-space indents, as this page shows it.', match: null });
    } else {
      const expected = signed === null ? null : signed.code;
      const note = expected !== null
        ? (expected === codeSum ? "It matches the catalogue's signed entry." : `It doesn't match the catalogue's signed entry, ${expected}.`)
        : origin === 'bundled'
          ? "The code the extension runs: compare it with sha256sum of the adapter's adapter.js in the extension's source repository."
          : 'Compare it with sha256sum of the adapter.js you chose.';
      out.push({ id: 'code', label: 'adapter.js', sha256: codeSum, note, match: expected === null ? null : expected === codeSum });
    }
    if (json !== null) {
      const note = json.form === 'canonical'
        ? "The catalogue keeps the manifest inside its pack: this is its SHA-256 as JSON with two-space indents and a last line end, as Copy as a new adapter writes adapter.json."
        : origin === 'bundled'
          ? "The file shipped with the extension: compare it with the repository's adapter.json."
          : 'The adapter.json you chose.';
      out.push({ id: 'json', label: 'adapter.json', sha256: await sha256(json.text, subtle), note, match: null });
    }
    if (signed !== null) {
      out.push({ id: 'pack', label: `Its pack, ${signed.path}`, sha256: signed.sha256, note: `As the repository's signed index.json gives it for version ${signed.version}, checked when it was added.`, match: null });
    }
    return out;
  }

  /** Everything the page shows of `details` but its digests. */
  function model(details, activity) {
    const m = details.manifest;
    return {
      title: `${m.name} ${m.version}`,
      name: m.name,
      who: who(details),
      domains: domains(details, activity),
      parties: parties(m),
      known: known(m),
      knownWrites: knownWrites(m),
      writes: writes(m),
      capabilities: capabilities(m),
      outputs: outputs(m),
      code: {
        heading: details.code.kind === 'recipe' ? 'Its recipe' : 'Its code: adapter.js',
        label: details.code.kind === 'recipe' ? 'the recipe' : 'adapter.js',
        text: details.code.text,
        lines: codeLines(details.code.text),
        note: details.code.kind === 'recipe'
          ? 'A recipe is data: it runs on Il Conto\'s recipe engine. Shown here as text, read-only; nothing here runs it.'
          : 'Read-only, as installed: shown here as text, never run here.',
      },
    };
  }

  const pad = (n) => String(n).padStart(2, '0');
  /** A time, as the person's clock says it. */
  function clock(iso) {
    const at = new Date(iso);
    return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
  }

  /**
   * What the page says of the last run's notice for adapter `id`: the kept
   * notice (`notice`, the background's, the latest run's only) if it is
   * this adapter's, else why there is none. `record` is its last run's
   * domains (runner/activity.js), or undefined.
   */
  function noticeView(notice, id, record) {
    if (notice && notice.adapter && notice.adapter.id === id) {
      return {
        text: notice.notice.text,
        blocked: notice.notice.blocked.map((b) => `${b.host}${typeof b.note === 'string' ? ` (${b.note})` : ''}: ${b.known ? `${b.known.method} ${b.known.url}` : b.method || 'a request'} at ${clock(b.at)}`),
      };
    }
    if (record === undefined) return { text: NOT_RUN, blocked: [] };
    if (record.blocked.length === 0) return { text: 'The guard blocked nothing during its last run, so it has no notice.', blocked: [] };
    return {
      text: "Its last run's notice isn't kept any more: the extension keeps the latest run's only. What the guard blocked is listed above, under Blocked.",
      blocked: [],
    };
  }

  /** When an export source last reached each destination, said plainly (as the export page says it). */
  function lastText(last) {
    const parts = [];
    if (last.ilconto) parts.push(`sent to Il Conto ${last.ilconto.slice(0, 10)}`);
    if (last.files) parts.push(`saved as files ${last.files.slice(0, 10)}`);
    return parts.length === 0 ? 'Not exported yet' : `Last ${parts.join(', ')}`;
  }

  /** The person's export sources that run adapter `id` (a source's key is `<kind>:<id>`). */
  const sourcesOf = (sources, id) => sources.filter((s) => s.key.slice(s.key.indexOf(':') + 1) === id);

  /** What "Export everything again" does to a source, said before the person confirms it. */
  function againText(name, from) {
    const start = from ? `from ${from}, the day you chose for its first export` : 'from as far back as the site goes';
    return `The next export of ${name} reads and sends its whole history again, ${start}. Il Conto drops the rows it already has; saved files hold all of it.`;
  }

  /**
   * The page over `doc`, adapter `id`, asking the background through `api`:
   * `activity` (runner/activity.js), `activityUi` (runner/activity-ui.js),
   * `subtle` (Web Crypto), `clipboard` (navigator.clipboard).
   */
  function createPage(doc, api, { id, activity, activityUi, subtle, clipboard }) {
    const $ = (name) => doc.getElementById(name);
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    let shown = null;
    let notice = null;
    let runs;
    const ui = activityUi.createActivityUi(doc, $('be-activity-host'), api, { adapter: id, prefix: 'be-activity', empty: NOT_RUN, listen: false, details: false, activity });

    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      throw new Error((answer && answer.error && answer.error.message) || "the extension didn't answer");
    };

    /** The page's state line; `back` shows the link to the adapters page. */
    function state(text, back) {
      $('be-state').textContent = text;
      $('be-state').hidden = text === '';
      $('be-back').hidden = !back;
    }

    function renderNotice() {
      const record = runs && runs.runs ? runs.runs[id] : undefined;
      const said = noticeView(notice, id, record);
      $('be-notice-text').textContent = said.text;
      $('be-notice-hosts').replaceChildren(...said.blocked.map((line) => el('li', { text: line })));
      $('be-notice-hosts').hidden = said.blocked.length === 0;
      return said;
    }

    function render(details, sums) {
      const m = model(details, activity);
      doc.title = `Il Conto extension: ${m.name}`;
      $('be-title').textContent = m.title;
      $('be-who').replaceChildren(...m.who.flatMap(([term, value]) => [el('dt', { text: term }), el('dd', { text: value })]));
      $('be-sums').replaceChildren(...sums.map((s) => el('li', { class: 'be-sum', 'data-id': s.id },
        el('span', { class: 'be-sum-label', text: `${s.label}: ` }),
        el('code', { class: 'be-sum-value', id: `be-sum-${s.id}`, text: s.sha256 }),
        el('span', { class: `be-sum-note${s.match === false ? ' be-sum-mismatch' : ''}`, text: ` ${s.note}` }))));
      $('be-hosts').replaceChildren(...m.domains.hosts.map((h) => el('li', { class: 'be-host' },
        el('code', { class: 'be-host-name', text: h.host }),
        el('span', { class: `be-host-reason be-reason-${h.reason.kind}`, text: ` ${h.reason.text}` }),
        ...(h.scope === null ? [] : [el('span', { class: 'be-host-scope', text: ` ${h.scope}` })]))));
      $('be-institutions').replaceChildren(...m.domains.institutions.map((t) => el('li', { text: t })));
      $('be-parties-note').textContent = m.parties.text;
      $('be-parties').replaceChildren(...m.parties.parties.map((p) => el('li', { class: 'be-host' },
        el('code', { class: 'be-host-name', text: p.host }),
        el('span', { class: 'be-host-reason be-reason-third-party', text: ` ${p.text}.` }),
        el('span', { class: 'be-host-scope', text: ` ${p.may}` }),
        ...(p.scope === null ? [] : [el('span', { class: 'be-host-scope', text: ` ${p.scope}` })]))));
      $('be-parties').hidden = m.parties.parties.length === 0;
      $('be-parties-none').textContent = m.parties.none || '';
      $('be-parties-none').hidden = m.parties.none === null;
      $('be-known-note').textContent = m.known.text;
      $('be-known').replaceChildren(...m.known.hosts.map((k) => el('li', { class: 'be-host' },
        el('code', { class: 'be-host-name', text: k.host }),
        el('span', { class: 'be-host-reason be-reason-known-blocked', text: ` ${k.note}` }))));
      $('be-known').hidden = m.known.hosts.length === 0;
      $('be-known-none').textContent = m.known.none || '';
      $('be-known-none').hidden = m.known.none === null;
      $('be-known-writes-note').textContent = m.knownWrites.text;
      $('be-known-writes').replaceChildren(...m.knownWrites.writes.map((k) => el('li', { class: 'be-host' },
        el('code', { class: 'be-host-name', text: `${k.method} ${k.url}` }),
        el('span', { class: 'be-host-reason be-reason-known-blocked', text: ` ${k.note}` }))));
      $('be-known-writes').hidden = m.knownWrites.writes.length === 0;
      $('be-known-writes-none').textContent = m.knownWrites.none || '';
      $('be-known-writes-none').hidden = m.knownWrites.none === null;
      $('be-writes').replaceChildren(...m.writes.lines.map((t) => el('li', { text: t })));
      $('be-writes-blocked').textContent = m.writes.blocked;
      $('be-caps').replaceChildren(...m.capabilities.map((c) => el('li', { class: 'be-cap', 'data-id': c.id },
        el('span', { class: 'be-cap-name', text: c.name }),
        ...(c.trust ? [el('span', { class: 'be-trust', text: 'Needs trust' })] : []),
        el('p', { class: 'be-cap-text', text: c.text }))));
      $('be-outputs').replaceChildren(...m.outputs.map((t) => el('li', { text: t })));
      $('be-code-title').textContent = m.code.heading;
      $('be-code-note').textContent = `${m.code.note} ${m.code.lines.length} line${m.code.lines.length === 1 ? '' : 's'}.`;
      $('be-code-copy').setAttribute('aria-label', `Copy ${m.code.label}`);
      $('be-code-text').replaceChildren(...m.code.lines.map((line) => el('span', { class: 'be-code-line', text: line })));
      $('be-details').hidden = false;
      return m;
    }

    async function copy() {
      if (shown === null) return false;
      try {
        await clipboard.writeText(shown.code.text);
      } catch {
        $('be-code-status').textContent = "Couldn't copy: select the code and copy it instead.";
        return false;
      }
      $('be-code-status').textContent = `Copied ${shown.code.label}.`;
      return true;
    }

    /** The source "Export everything again" waits to be confirmed for. */
    let again = null;

    /** Its export sources, each with "Export everything again"; the section hidden when it is none. */
    async function renderSources() {
      let sources;
      try {
        sources = sourcesOf(await ask({ action: 'export-sources' }), id);
      } catch {
        sources = [];
      }
      $('be-export').hidden = sources.length === 0;
      $('be-export-list').replaceChildren(...sources.map((source) => {
        const button = el('button', { type: 'button', class: 'be-link', text: `Export everything again from ${source.name}` });
        button.addEventListener('click', () => askAgain(source));
        return el('li', { class: 'be-adapter' },
          el('div', { class: 'be-adapter-meta', text: `${source.url} · ${lastText(source.last)}` }),
          button);
      }));
      return sources;
    }

    function askAgain(source) {
      again = source.key;
      $('be-again-text').textContent = againText(source.name, source.from);
      $('be-again').hidden = false;
      $('be-again-yes').focus();
    }

    function closeAgain() {
      again = null;
      $('be-again').hidden = true;
    }

    /** Confirmed: the source's last exports forgotten. */
    async function confirmAgain() {
      const key = again;
      closeAgain();
      try {
        const source = await ask({ action: 'export-source-again', key });
        $('be-export-status').textContent = `${source.name}'s next export sends its whole history.`;
      } catch (error) {
        $('be-export-status').textContent = `Not done: ${error.message}.`;
      }
      return renderSources();
    }

    /** Reads the adapter and shows it, with its last run; answers what it showed, or null. */
    async function load() {
      if (!id) {
        state("This page's address names no adapter: open Details from the Adapters page.", true);
        return null;
      }
      let details;
      try {
        details = await ask({ action: 'adapter-details', id });
      } catch {
        state("The extension couldn't read this adapter just now: reload the page to try again.", false);
        return null;
      }
      if (details === null) {
        state(`No adapter ${id} is in this browser: it may have been removed. The Adapters page lists those you have.`, true);
        return null;
      }
      const sums = await checksums(details, subtle);
      shown = render(details, sums);
      state('', false);
      const kept = await api.storage.local.get([NOTICE, activity.KEY]);
      notice = kept[NOTICE] || null;
      runs = kept[activity.KEY];
      ui.render(runs);
      renderNotice();
      await renderSources();
      return { model: shown, sums };
    }

    api.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (has(changes, NOTICE)) notice = changes[NOTICE].newValue || null;
      if (has(changes, activity.KEY)) {
        runs = changes[activity.KEY].newValue;
        ui.render(runs);
      }
      if (shown !== null && (has(changes, NOTICE) || has(changes, activity.KEY))) renderNotice();
    });
    $('be-code-copy').addEventListener('click', () => copy());
    $('be-again-yes').addEventListener('click', () => confirmAgain());
    $('be-again-no').addEventListener('click', closeAgain);
    return { load, copy, renderNotice, renderSources, askAgain, confirmAgain, get shown() { return shown; } };
  }

  function start(root) {
    const id = new URLSearchParams(root.location.search).get('id');
    const page = createPage(root.document, root.browser || root.chrome, {
      id,
      activity: root.IlContoActivity,
      activityUi: root.IlContoActivityUi,
      subtle: root.crypto.subtle,
      clipboard: root.navigator.clipboard,
    });
    root.IlContoAdapterDetails = page;
    // An update of this adapter waiting for approval, with Review (runner/waiting-ui.js, Design C).
    root.IlContoDetailsWaiting = root.IlContoWaitingUi.mount(root, { adapter: id }).ui;
    page.ready = page.load();
    return page;
  }

  return { NOTICE, NOT_RUN, OUTPUTS, BLOCKED, KNOWN, KNOWN_WRITES, lastText, sourcesOf, againText, originText, who, domains, PARTIES, parties, known, knownWrites, writeText, writes, capabilities, outputs, codeLines, sha256, checksums, model, clock, noticeView, createPage, start };
});
