// Il Conto extension: one adapter's Details page (ADR-1002, decision 15;
// the user's request of 2026-11-25).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// `runner/adapter-details.html?id=<id>`, for a bundled adapter, one added
// from the catalogue (a code adapter or a recipe) or a local one, opened from
// the adapters page ("Details") and from a run's domains (the adapter's
// name). It answers "what does it do" first (the usability assessment's
// design B, approved by the user on 2026-11-29), then says, as installed:
// - what it does, in a few sentences: what it reads and from whom, how many
//   domains it may reach, what it may send, what needs your trust; and its
//   last run in short (when, how it ended, its counts, a link down to its
//   domains); then "On this page", a link to each section;
// - the domains it may reach, each with the reason the manifest gives (the
//   host's own purpose, ADR-1009, else a declared third party's:
//   runner/activity.js's `purposeOf`), the institution's own marked as such
//   (with the host's purpose when it has one);
// - the third parties the site needs, and the hosts and writes its
//   institutions' pages are known to load that it doesn't need, each with its
//   note (ADR-1011's `known_blocked`), which stay blocked;
// - its writes, and that everything else that writes is blocked;
// - its capabilities, each in a plain sentence, those that need trust
//   flagged as the catalogue flags them;
// - what it produces;
// - its last run's domains (runner/activity-ui.js) and the last run's notice;
// - when it is one of the person's export sources, when each last reached
//   Il Conto and files, with "Export everything again" (ADR-1052): once the
//   person confirms, the source's last exports are forgotten, so its next
//   export sends its whole history;
// - who: its name, id, version, maintainer, licence, countries and
//   institutions, where it came from and how far it was reviewed, and the
//   SHA-256 of its adapter.js and adapter.json, to compare with the
//   catalogue's signed entry or the repository's files, beside
// - its code, read-only, folded until asked for, with line numbers and a
//   Copy button outside the fold: shown as text, never run here.
// Everything comes from the background (`adapter-details`), which reads the
// extension's own files and storage; the digests are made here, with the
// browser's Web Crypto. Nothing loads from the network, nothing is looked up.
// Its words are the extension's tables' (runner/i18n.js, `details_` keys),
// in the browser's language.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n) => {
  'use strict';

  /** Where the background keeps the last run's notice (runner/background.js's NOTICE). */
  const NOTICE = 'ilconto.notice';
  /** The page's sections in order, each with its title's words: "On this page"'s list and select. */
  const TOC = [
    ['be-s-hosts', 'details_hosts_title'], ['be-s-parties', 'details_parties_title'], ['be-s-known', 'details_known_title'],
    ['be-s-known-writes', 'details_known_writes_title'], ['be-s-writes', 'details_writes_title'], ['be-s-caps', 'details_caps_title'],
    ['be-s-outputs', 'details_outputs_title'], ['be-s-run', 'details_run_title'], ['be-export', 'details_export_title'],
    ['be-s-who', 'details_toc_who'], ['be-s-code', 'details_toc_code'],
  ];
  /** The page's words (runner/i18n.js), in its language: English until `useLanguage` (the page's start) says otherwise. */
  let t = I18n.words('en');
  /** The page's words from now on, in `lang`; answers them. */
  function useLanguage(lang) {
    t = I18n.words(I18n.language(lang));
    return t;
  }
  /** What each output is, in words: each its key. */
  const OUTPUTS = {
    accounts: 'details_output_accounts',
    transactions: 'details_output_transactions',
    investments: 'details_output_investments',
    receipts: 'details_output_receipts',
    balances: 'details_output_balances',
    statements: 'details_output_statements',
    grants: 'details_output_grants',
    claims: 'details_output_claims',
  };
  /** What each output is, in a word, for the summary at the top: each its key. */
  const OUTPUTS_SHORT = {
    accounts: 'details_produces_accounts',
    transactions: 'details_produces_transactions',
    investments: 'details_produces_investments',
    receipts: 'details_produces_receipts',
    balances: 'details_produces_balances',
    statements: 'details_produces_statements',
    grants: 'details_produces_grants',
    claims: 'details_produces_claims',
  };

  /** What Il Conto tells it it already has, each kind of its `known` the approval's sentence (ADR-1329). */
  const KNOWN = { receipts: 'adapters_known_receipts', item_details: 'adapters_known_item_details' };

  const list = (items) => items.join(', ');
  /** `items` as words: "a", "a and b", "a, b and c". */
  const andList = (items) => (items.length < 2 ? items.join('') : t('details_list_and', { items: items.slice(0, -1).join(', '), last: items.at(-1) }));
  const has = (object, key) => object !== null && typeof object === 'object' && Object.prototype.hasOwnProperty.call(object, key);

  /** Where the adapter came from and how far it was reviewed, in a sentence. */
  function originText(details) {
    const { origin, kept } = details;
    if (origin === 'bundled') return t('details_origin_bundled');
    if (origin === 'local') return t('details_origin_local');
    const from = kept.catalogue;
    const said = origin === 'recipe' ? t('details_origin_recipe', { repo: from.name, url: from.url })
      : kept.review === 'reviewed' ? t('details_origin_reviewed', { repo: from.name, url: from.url, reviewers: list(kept.reviewers) })
        : t('details_origin_unreviewed', { repo: from.name, url: from.url });
    // From someone's repository: "Not reviewed by Il Conto", with its key (ADR-1182 decision 6).
    return from.official ? said : `${said} ${t('label_not_reviewed', { repository: from.name, url: from.url, key: from.keyId || '' })}.`;
  }

  /** The "who" rows: [term, description]. */
  function who(details) {
    const m = details.manifest;
    const rows = [
      [t('details_who_name'), m.name],
      [t('details_who_id'), details.id],
      [t('details_who_version'), m.version],
      [t('details_who_maintainer'), m.maintainer.name],
      [t('details_who_licence'), m.license || t('details_not_given')],
      [t('details_who_countries'), (m.countries || []).length > 0 ? list(m.countries) : t('details_not_given')],
      [t('details_who_institutions'), list(m.institutions.map((i) => `${i.name} (${i.domain})`))],
      [t('details_who_origin'), originText(details)],
    ];
    if (details.kept !== null) rows.push([t('details_who_added'), details.kept.added]);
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
      const own = institution === undefined ? null : t('details_host_own', { name: institution.name });
      const reason = own !== null
        ? { kind: 'institution', text: purpose === null ? own : t('details_host_own_purpose', { own, purpose }) }
        : purpose !== null ? { kind: 'purpose', text: purpose } : { kind: 'none', text: t('details_host_no_reason') };
      return { host, reason, scope: host.startsWith('*.') ? t('details_host_scope', { domain }) : null };
    });
    const institutions = m.institutions.map((i) => t('details_institution_domain', { domain: i.domain, name: i.name, own: t('details_host_own', { name: i.name }) }));
    return { hosts, institutions };
  }

  /** A third party's grants (ADR-1002 decision 31) as words: "scripts", "style sheets and fonts", ...: each its key. */
  const MAY_WORDS = { scripts: 'details_may_scripts', styles: 'details_may_styles', fonts: 'details_may_fonts', images: 'details_may_images', reads: 'details_may_reads' };
  const mayList = (may) => andList(['scripts', 'styles', 'fonts', 'images', 'reads'].filter((m) => may.includes(m)).map((m) => t(MAY_WORDS[m])));
  const mayText = (may) => t('details_may_only', { may: mayList(may) });

  /**
   * The third parties the site can't run without (ADR-1002 decision 31):
   * [{host, text, may, scope}] ("Allowed by the site script: <purpose>"); a
   * manifest that lists none hides the section (the usability review of
   * 2026-12-11: empty sections hidden, not explained).
   */
  function parties(manifest) {
    const listed = (manifest.third_parties || []).map((p) => {
      const may = Array.isArray(p.may) ? p.may : ['scripts'];
      return { host: p.domain, text: t('details_party_allowed', { purpose: p.purpose }), may: mayText(may), scope: p.domain.startsWith('*.') ? t('details_host_scope', { domain: p.domain.slice(2) }) : null };
    });
    return { text: t('details_parties_note'), parties: listed };
  }

  /**
   * The known blocked hosts (ADR-1011): [{host, note}] as the manifest
   * gives them, the note as written (none: the section hidden).
   */
  function known(manifest) {
    const hosts = (manifest.known_blocked || []).map((k) => ({ host: k.host, note: k.note }));
    return { text: t('details_known_note'), hosts };
  }

  /**
   * The known page writes (ADR-1011's amendment of 2026-11-27): [{method,
   * url, note}] as the manifest gives them (none: the section hidden).
   */
  function knownWrites(manifest) {
    const writes = (manifest.known_page_writes || []).map((k) => ({ method: k.method, url: k.url, note: k.note }));
    return { text: t('details_known_writes_note'), writes };
  }

  /** A write's `{name}` path segments (ADR-1009), as written. */
  const placeholdersOf = (url) => (String(url).match(/\{[a-z][a-z0-9_]*\}/g) || []);

  /** A declared write, in words: method, address, and what it is held to. */
  function writeText(w) {
    const held = [];
    const slots = placeholdersOf(w.url);
    if (slots.length > 0) held.push(t.plural('details_write_slots', slots.length, { slots: list(slots) }));
    if (w.graphql === true) held.push(t('details_write_graphql'));
    if (Array.isArray(w.operations) && w.operations.length > 0) held.push(t('details_write_operations', { operations: list(w.operations) }));
    if (Array.isArray(w.aura_actions)) held.push(t('details_write_aura', { actions: list(w.aura_actions) }));
    if (Array.isArray(w.server_actions)) held.push(t('details_write_server', { actions: list(w.server_actions) }));
    if (w.refresh === true) held.push(t('details_write_refresh'));
    return `${w.method} ${w.url}${held.length > 0 ? ` (${held.join('; ')})` : ''}`;
  }

  /** Its writes, and the line saying the rest is blocked. */
  function writes(manifest) {
    const declared = manifest.writes || [];
    const narrowed = declared.some((w) => Array.isArray(w.aura_actions) || Array.isArray(w.server_actions));
    return {
      lines: declared.length > 0 ? declared.map(writeText) : [t('details_writes_none')],
      blocked: narrowed ? `${t('details_writes_blocked')} ${t('details_writes_narrowed')}` : t('details_writes_blocked'),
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
      out.push({ id: 'page_script', name: t('details_cap_page_script'), text: t('details_cap_page_script_text'), trust: true });
    }
    if (caps.capture_header) {
      const { headers, hosts, paths } = caps.capture_header;
      const params = { headers: list(headers), hosts: list(hosts) };
      out.push({
        id: 'capture_header',
        name: t('details_cap_capture_header'),
        text: Array.isArray(paths) && paths.length > 0
          ? t('details_cap_capture_header_paths_text', { ...params, paths: list(paths) })
          : t('details_cap_capture_header_text', params),
        trust: true,
      });
    }
    if (caps.read_cookie) {
      out.push({ id: 'read_cookie', name: t('details_cap_read_cookie'), text: t('details_cap_read_cookie_text', { names: list(caps.read_cookie.names) }), trust: true });
    }
    if (caps.read_storage) {
      out.push({ id: 'read_storage', name: t('details_cap_read_storage'), text: t('details_cap_read_storage_text', { keys: list(caps.read_storage.keys) }), trust: false });
    }
    if (caps.download) {
      out.push({ id: 'download', name: t('details_cap_download'), text: t('details_cap_download_text'), trust: false });
    }
    if (caps.download && caps.download_bytes) {
      const { media_types: types, max_bytes: max } = caps.download_bytes;
      const size = max >= 1024 * 1024 ? t('details_size_mib', { n: Math.floor(max / (1024 * 1024)) }) : t('details_size_kib', { n: Math.ceil(max / 1024) });
      out.push({ id: 'download_bytes', name: t('details_cap_download_bytes'), text: t('details_cap_download_bytes_text', { types: list(types), size }), trust: false });
    }
    if (caps.pdf) {
      out.push({ id: 'pdf', name: t('details_cap_pdf'), text: t('details_cap_pdf_text'), trust: false });
    }
    if (caps.navigate) {
      out.push({ id: 'navigate', name: t('details_cap_navigate'), text: t('details_cap_navigate_text'), trust: false });
    }
    // What Il Conto tells it it already has (its `known`, Il Conto's ADR-1283, ADR-1329).
    const known = (Array.isArray(manifest.known) ? manifest.known : []).filter((k) => has(KNOWN, k));
    if (known.length > 0) {
      const stores = andList((manifest.institutions || []).map((i) => i.name));
      out.push({ id: 'known', name: t('details_cap_known'), text: [...known.map((k) => t(KNOWN[k], { stores })), t('adapters_known_hint')].join(' '), trust: false });
    }
    if (out.length === 0) {
      out.push({ id: 'none', name: t('details_cap_none'), text: t('details_cap_none_text'), trust: false });
    }
    return out;
  }

  /** What it produces, in words. */
  const outputs = (manifest) => manifest.outputs.map((o) => (has(OUTPUTS, o) ? t(OUTPUTS[o]) : o));

  /**
   * What it does, in a few plain sentences, for the top of the page (the
   * usability assessment's design B, approved 2026-11-29): what it reads
   * and from whom, how many domains it may reach, what it may send, and
   * what it needs your trust for.
   */
  function summaryOf(manifest) {
    const produces = andList(manifest.outputs.map((o) => (has(OUTPUTS_SHORT, o) ? t(OUTPUTS_SHORT[o]) : o)));
    const reach = t.plural('details_summary_domains', manifest.hosts.length);
    const declared = manifest.writes || [];
    const targets = [...new Set(declared.map((w) => {
      try {
        return new URL(w.url.replace(/\{[a-z][a-z0-9_]*\}/g, 'x')).hostname;
      } catch {
        return w.url;
      }
    }))];
    const trusted = capabilities(manifest).filter((c) => c.trust).map((c) => c.name.toLowerCase());
    return {
      reads: t('details_summary_reads', { produces, institutions: andList(manifest.institutions.map((i) => i.name)), reach }),
      sends: declared.length === 0 ? t('details_summary_sends_none') : t.plural('details_summary_sends', declared.length, { hosts: andList(targets) }),
      trust: trusted.length === 0 ? t('details_summary_trust_none') : t('details_summary_trust', { capabilities: andList(trusted) }),
    };
  }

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
      out.push({ id: 'code', label: t('details_sum_recipe'), sha256: codeSum, note: t('details_sum_recipe_note'), match: null });
    } else {
      const expected = signed === null ? null : signed.code;
      const note = expected !== null
        ? (expected === codeSum ? t('details_sum_matches') : t('details_sum_mismatch', { expected }))
        : origin === 'bundled'
          ? t('details_sum_code_bundled')
          : t('details_sum_code_local');
      out.push({ id: 'code', label: 'adapter.js', sha256: codeSum, note, match: expected === null ? null : expected === codeSum });
    }
    if (json !== null) {
      // From a catalogue, adapter.json is the pack's text as signed (Il Conto's ADR-1357).
      const jsonSum = await sha256(json.text, subtle);
      const expected = signed === null ? null : signed.manifest;
      const note = expected !== null
        ? (expected === jsonSum ? t('details_sum_matches') : t('details_sum_mismatch', { expected }))
        : origin === 'bundled'
          ? t('details_sum_json_bundled')
          : t('details_sum_json_local');
      out.push({ id: 'json', label: 'adapter.json', sha256: jsonSum, note, match: expected === null ? null : expected === jsonSum });
    }
    if (signed !== null) {
      out.push({ id: 'pack', label: t('details_sum_pack', { path: signed.path }), sha256: signed.sha256, note: t('details_sum_pack_note', { version: signed.version }), match: null });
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
      summary: summaryOf(m),
      code: {
        heading: details.code.kind === 'recipe' ? t('details_code_recipe') : t('details_code_adapter'),
        label: details.code.kind === 'recipe' ? t('details_code_recipe_label') : 'adapter.js',
        text: details.code.text,
        lines: codeLines(details.code.text),
        note: details.code.kind === 'recipe' ? t('details_code_recipe_note') : t('details_code_note'),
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
        blocked: notice.notice.blocked.map((b) => t('details_notice_blocked', {
          host: typeof b.note === 'string' ? `${b.host} (${b.note})` : b.host,
          what: b.known ? `${b.known.method} ${b.known.url}` : b.method || t('details_notice_a_request'),
          at: clock(b.at),
        })),
      };
    }
    if (record === undefined) return { text: t('details_not_run'), blocked: [] };
    if (record.blocked.length === 0) return { text: t('details_notice_nothing'), blocked: [] };
    return { text: t('details_notice_gone'), blocked: [] };
  }

  /** When an export source last reached each destination, said plainly (as Settings says it). */
  function lastText(last) {
    const parts = [];
    if (last.ilconto) parts.push(t('details_last_ilconto', { day: last.ilconto.slice(0, 10) }));
    if (last.files) parts.push(t('details_last_files', { day: last.files.slice(0, 10) }));
    return parts.length === 0 ? t('details_last_none') : t('details_last', { parts: parts.join(', ') });
  }

  /** The person's export sources that run adapter `id` (a source's key is `<kind>:<id>`). */
  const sourcesOf = (sources, id) => sources.filter((s) => s.key.slice(s.key.indexOf(':') + 1) === id);

  /** What "Export everything again" does to a source, said before the person confirms it. */
  function againText(name) {
    // Everything the site gives, the first day the person chose aside (ADR-1052, amended 2026-12-21).
    return t('details_again_all', { name });
  }

  /**
   * The page over `doc`, adapter `id`, asking the background through `api`:
   * `activity` (runner/activity.js), `activityUi` (runner/activity-ui.js),
   * `subtle` (Web Crypto), `clipboard` (navigator.clipboard), `language`
   * (its words', the browser's by default).
   */
  function createPage(doc, api, { id, activity, activityUi, subtle, clipboard, language = I18n.here() }) {
    useLanguage(language);
    const $ = (name) => doc.getElementById(name);
    /** A note's first sentence, the rest under "What's this?" (runner/i18n.js). */
    const say = (node, text) => I18n.note(doc, node, text, t.lang);
    // The section picked in the narrow page's select: scrolled to, the keyboard on it.
    $('be-toc-select').addEventListener('change', () => {
      const node = $('be-toc-select').value === '' ? null : $($('be-toc-select').value);
      if (node !== null) {
        node.setAttribute('tabindex', '-1');
        node.scrollIntoView({ block: 'start' });
        node.focus();
      }
    });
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
    // Where "Works for me" opens for this adapter, or null (ADR-1184).
    let worksFor = null;
    let runs;
    const ui = activityUi.createActivityUi(doc, $('be-activity-host'), api, { adapter: id, prefix: 'be-activity', empty: t('details_not_run'), listen: false, details: false, say: (text) => tell(text), activity });

    const ask = async (message) => {
      const answer = await api.runtime.sendMessage(message);
      if (answer && answer.ok) return answer.value;
      // The background's error: its words' key and values, for this page to word (runner/i18n.js).
      const error = new Error((answer && answer.error && answer.error.message) || "the extension didn't answer");
      if (answer && answer.error) Object.assign(error, { word: answer.error.word, params: answer.error.params });
      throw error;
    };

    /** The page's one status region says `text` (what the person's last step did, also said beside it). */
    const tell = (text) => {
      $('be-status').textContent = text;
    };

    /** The page's state line, said in the status region too; `back` shows the link to the adapters page. */
    function state(text, back) {
      $('be-state').textContent = text;
      tell(text);
      $('be-state').hidden = text === '';
      $('be-back').hidden = !back;
    }

    function renderNotice() {
      const record = runs && runs.runs ? runs.runs[id] : undefined;
      const said = noticeView(notice, id, record);
      $('be-notice-text').textContent = said.text;
      $('be-notice-hosts').replaceChildren(...said.blocked.map((line) => el('li', { text: line })));
      $('be-notice-hosts').hidden = said.blocked.length === 0;
      renderLastRun(record);
      return said;
    }

    /**
     * Its last run, in short, at the top: when, how it ended, its counts,
     * and a link down to its domains; that it hasn't run, else.
     */
    function renderLastRun(record) {
      const host = $('be-summary-run');
      if (record === undefined) {
        host.replaceChildren(el('span', { text: t('details_not_run') }));
        return null;
      }
      const view = activity.view(record);
      const ended = activityUi.outcomeOf(view);
      const link = el('a', { class: 'be-link', href: '#be-s-run', id: 'be-summary-run-link', text: t('details_summary_run_link') });
      // "Works for me" after a run that ended well (ADR-1184): opened only on the person's press.
      const ok = view.outcome && ['complete', 'partial'].includes(view.outcome.outcome);
      const works = ok && worksFor !== null ? [el('span', { class: 'be-count-sep', text: ' · ' }), el('button', { class: 'be-link', type: 'button', id: 'be-works', text: t('details_works_for_me') })] : [];
      if (works.length > 0) {
        works[1].setAttribute('aria-describedby', 'be-works-note');
        works[1].addEventListener('click', () => api.tabs.create({ url: worksFor }));
        works.push(el('span', { class: 'be-note', id: 'be-works-note', text: ` ${t('details_works_note')}` }));
      }
      host.replaceChildren(
        el('span', { class: 'be-run-when', text: activityUi.span(view) }),
        el('span', { class: 'be-count-sep', text: ' · ' }),
        el('span', { class: `be-outcome be-outcome-${ended.tone}`, text: ended.text }),
        el('span', { class: 'be-count-sep', text: ' · ' }),
        el('span', { class: 'be-summary-counts', text: activityUi.summary(view) }),
        el('span', { class: 'be-count-sep', text: ' · ' }),
        link,
        ...works);
      return view;
    }

    function render(details, sums) {
      const m = model(details, activity);
      doc.title = t('details_page_named', { name: m.name });
      $('be-title').textContent = m.title;
      $('be-summary-reads').textContent = m.summary.reads;
      $('be-summary-sends').textContent = m.summary.sends;
      $('be-summary-trust').textContent = m.summary.trust;
      $('be-who').replaceChildren(...m.who.flatMap(([term, value]) => [el('dt', { text: term }), el('dd', { text: value })]));
      $('be-sums').replaceChildren(...sums.map((s) => el('li', { class: 'be-sum', 'data-id': s.id },
        el('span', { class: 'be-sum-label', text: `${s.label}: ` }),
        el('code', { class: 'be-sum-value', id: `be-sum-${s.id}`, text: s.sha256 }),
        el('span', { class: `be-sum-note${s.match === false ? ' be-sum-mismatch' : ''}`, text: ` ${s.note}` }))));
      $('be-hosts').replaceChildren(...m.domains.hosts.map((h) => el('li', { class: 'be-host' },
        el('code', { class: 'be-host-name', text: h.host }),
        el('span', { class: `be-host-reason be-reason-${h.reason.kind}`, text: ` ${h.reason.text}` }),
        ...(h.scope === null ? [] : [el('span', { class: 'be-host-scope', text: ` ${h.scope}` })]))));
      $('be-institutions').replaceChildren(...m.domains.institutions.map((x) => el('li', { text: x })));
      say($('be-parties-note'), m.parties.text);
      $('be-parties').replaceChildren(...m.parties.parties.map((p) => el('li', { class: 'be-host' },
        el('code', { class: 'be-host-name', text: p.host }),
        el('span', { class: 'be-host-reason be-reason-third-party', text: ` ${p.text}.` }),
        el('span', { class: 'be-host-scope', text: ` ${p.may}` }),
        ...(p.scope === null ? [] : [el('span', { class: 'be-host-scope', text: ` ${p.scope}` })]))));
      $('be-s-parties').hidden = m.parties.parties.length === 0;
      say($('be-known-note'), m.known.text);
      $('be-known').replaceChildren(...m.known.hosts.map((k) => el('li', { class: 'be-host' },
        el('code', { class: 'be-host-name', text: k.host }),
        el('span', { class: 'be-host-reason be-reason-known-blocked', text: ` ${k.note}` }))));
      $('be-s-known').hidden = m.known.hosts.length === 0;
      say($('be-known-writes-note'), m.knownWrites.text);
      $('be-known-writes').replaceChildren(...m.knownWrites.writes.map((k) => el('li', { class: 'be-host' },
        el('code', { class: 'be-host-name', text: `${k.method} ${k.url}` }),
        el('span', { class: 'be-host-reason be-reason-known-blocked', text: ` ${k.note}` }))));
      $('be-s-known-writes').hidden = m.knownWrites.writes.length === 0;
      for (const part of ['parties', 'known', 'known-writes']) $(`be-toc-${part}`).hidden = $(`be-s-${part}`).hidden;
      $('be-writes').replaceChildren(...m.writes.lines.map((x) => el('li', { text: x })));
      say($('be-writes-blocked'), m.writes.blocked);
      $('be-caps').replaceChildren(...m.capabilities.map((c) => el('li', { class: 'be-cap', 'data-id': c.id },
        el('span', { class: 'be-cap-name', text: c.name }),
        ...(c.trust ? [el('span', { class: 'be-trust', text: t('details_needs_trust') })] : []),
        el('p', { class: 'be-cap-text', text: c.text }))));
      $('be-outputs').replaceChildren(...m.outputs.map((x) => el('li', { text: x })));
      $('be-code-title').textContent = m.code.heading;
      say($('be-code-note'), `${m.code.note} ${t.plural('details_code_lines', m.code.lines.length)}`);
      // Folded: its lines shown when asked (the Copy button outside the fold).
      $('be-code-show').textContent = t.plural('details_code_show', m.code.lines.length);
      $('be-code-copy').setAttribute('aria-label', t('details_copy_label', { label: m.code.label }));
      $('be-code-text').replaceChildren(...m.code.lines.map((line) => el('span', { class: 'be-code-line', text: line })));
      $('be-details').hidden = false;
      sectionNav();
      return m;
    }

    /** The sections' nav as a select (a narrow page's): one option per section shown, the first "Go to a section". */
    function sectionNav() {
      const select = $('be-toc-select');
      const shown = TOC.filter(([section]) => { const node = $(section); return node !== null && !node.hidden; });
      select.replaceChildren(el('option', { value: '', text: t('details_toc_choose') }), ...shown.map(([section, key]) => el('option', { value: section, text: t(key) })));
      select.value = '';
    }

    async function copy() {
      if (shown === null) return false;
      try {
        await clipboard.writeText(shown.code.text);
      } catch {
        $('be-code-status').textContent = t('details_copy_failed');
        tell(t('details_copy_failed'));
        return false;
      }
      $('be-code-status').textContent = t('details_copied', { label: shown.code.label });
      tell($('be-code-status').textContent);
      return true;
    }

    /** The source "Export everything again" waits to be confirmed for. */
    let again = null;

    /** Its export sources, each with "Export everything again"; the section (and its link) hidden when it is none. */
    async function renderSources() {
      let sources;
      try {
        sources = sourcesOf(await ask({ action: 'export-sources' }), id);
      } catch {
        sources = [];
      }
      $('be-export').hidden = sources.length === 0;
      $('be-toc-export').hidden = sources.length === 0;
      sectionNav();
      $('be-export-list').replaceChildren(...sources.map((source) => {
        const button = el('button', { type: 'button', class: 'be-link', text: t('details_again_button', { name: source.name }) });
        button.addEventListener('click', () => askAgain(source));
        return el('li', { class: 'be-adapter' },
          el('div', { class: 'be-adapter-meta', text: `${source.url} · ${lastText(source.last)}` }),
          button);
      }));
      return sources;
    }

    function askAgain(source) {
      again = source.key;
      $('be-again-text').textContent = againText(source.name);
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
        $('be-export-status').textContent = t('details_again_done', { name: source.name });
      } catch (error) {
        $('be-export-status').textContent = t('details_not_done', { reason: t.word(error) });
      }
      tell($('be-export-status').textContent);
      return renderSources();
    }

    /** Reads the adapter and shows it, with its last run; answers what it showed, or null. */
    async function load() {
      if (!id) {
        state(t('details_no_id'), true);
        return null;
      }
      let details;
      try {
        details = await ask({ action: 'adapter-details', id });
      } catch {
        state(t('details_unreadable'), false);
        return null;
      }
      if (details === null) {
        state(t('details_gone', { id }), true);
        return null;
      }
      const sums = await checksums(details, subtle);
      worksFor = typeof details.works === 'string' ? details.works : null;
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
    return { load, copy, renderNotice, renderLastRun, renderSources, askAgain, confirmAgain, get shown() { return shown; } };
  }

  function start(root) {
    const language = root.IlContoI18n.here();
    // The page's static words (its data-i18n keys), then the rest as it draws.
    root.IlContoI18n.localize(root.document, language);
    const id = new URLSearchParams(root.location.search).get('id');
    const page = createPage(root.document, root.browser || root.chrome, {
      id,
      activity: root.IlContoActivity,
      activityUi: root.IlContoActivityUi,
      subtle: root.crypto.subtle,
      clipboard: root.navigator.clipboard,
      language,
    });
    root.IlContoAdapterDetails = page;
    // An update of this adapter waiting for approval, with Review (runner/waiting-ui.js, Design C).
    root.IlContoDetailsWaiting = root.IlContoWaitingUi.mount(root, { adapter: id }).ui;
    page.ready = page.load();
    return page;
  }

  return { NOTICE, OUTPUTS, OUTPUTS_SHORT, useLanguage, lastText, sourcesOf, againText, originText, who, domains, parties, known, knownWrites, writeText, writes, capabilities, outputs, summaryOf, codeLines, sha256, checksums, model, clock, noticeView, createPage, start };
});
