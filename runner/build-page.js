// Il Conto extension: the build page (runner/build.html, ADR-1180 decisions
// 2, 3 and 6, ADR-1185).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Opened beside the site's tab from the side panel ("build one", "Repair
// this adapter"): `?tab=<id>` and, for a repair, `&repair=<adapter id>`. It
// asks what the person wants, then shows each step's masked shape in full
// before anything is sent ("What goes to your Il Conto's AI"), with the
// engine Il Conto will use (a cloud one asked first, once a build); a
// refusal says which part held a value and that nothing was sent. A draft
// that passed its checks is shown as any local adapter's approval: the
// manifest in plain words with the model's reasons beside what needs trust,
// recipe or code and why, the check run's counts, the hosts it reached or
// was blocked from, its rows (the person's only, never sent) and its code,
// folded. "Approve and add" keeps it. A build stopped (a rate limit, a robot
// check, a sign-in) says what happened and keeps the draft so far; it never
// retries on its own. Closing the page drops the draft and ends the build.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.start(root);
})(globalThis, (I18n) => {
  'use strict';

  const t = () => I18n.words(I18n.here());

  /** What each stop says (ADR-1185 decision 4). */
  const STOPS = { busy: 'build_stop_busy', robot_check: 'build_stop_robot_check', signed_out: 'build_stop_signed_out' };
  /** What the status line says in each phase. */
  const PHASES = {
    opened: 'build_phase_opened', ready: 'build_phase_ready', confirm: 'build_phase_confirm', sending: 'build_phase_sending',
    looking: 'build_phase_looking', checking: 'build_phase_checking', review: 'build_phase_review', added: 'build_phase_added', gave_up: 'build_phase_gave_up',
  };
  /** What each capability needing trust lets an adapter do. */
  const TRUST = { page_script: 'adapters_trust_page_script', capture_header: 'adapters_trust_capture_header', read_cookie: 'adapters_trust_read_cookie' };

  /** A step's shape as the page shows it: every part, in full. */
  function shapeText(payload) {
    const w = t();
    return [
      `${w('build_part_outline')}\n${payload.outline}`,
      ...payload.answers.map((a, i) => `${w('build_part_answer', { n: i + 1 })}\n${a.request}\n${a.shape}`),
      `${w('build_part_requests')}\n${payload.requests.join('\n')}`,
      ...(payload.notes.length > 0 ? [`${w('build_part_notes')}\n${payload.notes.join('\n')}`] : []),
    ].join('\n\n');
  }

  /** The approval's lines (ADR-1180 decision 6): what it reaches and does, why it needs trust, how its checks went. */
  function reviewLines(state) {
    const w = t();
    const { draft, check, synthetic } = state;
    const m = draft.manifest;
    const hosts = m.hosts.map((h) => (typeof h === 'string' ? h : h.host));
    const lines = [
      w('build_review_origin'),
      draft.target === 'code' ? w('build_review_code', { reason: draft.code_reason, detail: draft.code_reason_detail || '' }) : w('build_review_recipe'),
      w('adapters_reaches', { name: m.name, hosts: hosts.join(', ') }),
      (m.writes || []).length > 0 ? w('adapters_may_send', { writes: m.writes.map((x) => `${x.method} ${x.url}`).join('; ') }) : w('adapters_sends_nothing'),
    ];
    const caps = m.capabilities || {};
    for (const cap of ['page_script', 'capture_header', 'read_cookie'].filter((c) => caps[c])) {
      const why = draft.reasons.find((r) => r.capability === cap);
      lines.push(w('build_review_trust', { what: w(TRUST[cap]), reason: why ? why.reason : '' }));
    }
    if (caps.read_storage) lines.push(w('adapters_storage', { keys: caps.read_storage.keys.join(', ') }));
    if (caps.read_cookie) lines.push(w('adapters_cookies', { names: caps.read_cookie.names.join(', ') }));
    if (draft.summary) lines.push(w('build_review_summary', { summary: draft.summary }));
    lines.push(w('build_review_counts', { counts: Object.entries(check.counts).map(([k, n]) => `${k} ${n}`).join(', ') || '0' }));
    lines.push(w('build_review_contacted', { hosts: check.contacted.join(', ') || '-' }));
    lines.push(w('build_review_blocked', { hosts: check.blocked.join(', ') || '-' }));
    lines.push(synthetic.matches ? w('build_review_synthetic') : w('build_review_synthetic_failed'));
    return lines;
  }

  /**
   * The page over `doc` with `build` (runner/build.js's createBuild, its
   * state's changes drawn by `draw`), asking the browser (`api`) for the
   * site's permission before the first read.
   */
  function createPage(doc, api) {
    const $ = (id) => doc.getElementById(id);
    let build = null;

    /**
     * The page's one status region (the redesign of 2026-12-19): what the build
     * is doing, or why it stopped (`kind` error) or what it added (success).
     */
    function status(text, kind) {
      const node = $('be-status');
      node.textContent = text;
      node.className = `be-status ${kind}`;
    }

    function draw(state) {
      const w = t();
      // The site in the title; with none, where to start instead (the usability review of 2026-12-11).
      $('be-build-heading').textContent = state.repair ? w('build_repair_title', { name: state.repair.name }) : state.site ? w('build_title_for', { host: state.site.host }) : w('build_title');
      $('be-build-site').textContent = state.site ? '' : w('build_no_site');
      $('be-build-site').hidden = Boolean(state.site);
      $('be-build-step').hidden = state.build === null;
      if (state.build !== null) {
        const engine = state.build.engine || {};
        $('be-build-engine').textContent = w(engine.local ? 'build_engine_local' : 'build_engine_cloud', { model: engine.model || '', engine: engine.engine || '' });
      }
      $('be-build-confirm').hidden = state.phase !== 'confirm';
      if (state.phase === 'confirm') $('be-build-confirm-text').textContent = w('build_confirm', { model: (state.build.engine || {}).model || '' });
      $('be-build-shape-text').textContent = state.payload ? shapeText(state.payload) : '';
      $('be-build-send').hidden = state.phase !== 'ready';
      $('be-build-send').textContent = w('build_send', { n: state.step + 1 });
      $('be-build-review').hidden = state.phase !== 'review';
      if (state.phase === 'review') {
        $('be-build-review-lines').replaceChildren(...reviewLines(state).map((l) => Object.assign(doc.createElement('li'), { textContent: l })));
        $('be-build-rows').textContent = JSON.stringify(state.check.rows, null, 2);
        $('be-build-code').textContent = state.draft.target === 'code' ? state.draft.source : state.draft.entry.recipe;
      }
      let said = '';
      let kind = 'info';
      if (state.phase === 'refused') [said, kind] = [w('build_refused', { parts: state.leaks.map((l) => w('build_leak', { field: l.field, rule: l.rule })).join('; ') }), 'error'];
      else if (state.phase === 'failed') [said, kind] = [state.error.word ? w.word(state.error.word) : state.error.message, 'error'];
      else if (state.phase === 'stopped') [said, kind] = [w(STOPS[state.stop]), 'error'];
      else if (state.phase === 'gave_up') [said, kind] = [w('build_phase_gave_up', { why: state.why }), 'error'];
      else if (state.phase === 'added') [said, kind] = [w(state.added.waiting ? 'build_phase_waiting' : 'build_phase_added', { id: state.added.id }), 'success'];
      else if (Object.prototype.hasOwnProperty.call(PHASES, state.phase)) said = w(PHASES[state.phase]);
      status(said, kind);
      $('be-build-start').disabled = !state.site || state.build !== null || state.phase === 'failed';
    }

    async function start() {
      const { domain } = build.state.site;
      const wanted = { origins: [`https://${domain}/*`, `https://*.${domain}/*`] };
      const granted = (await api.permissions.contains(wanted)) || (await api.permissions.request(wanted));
      if (!granted) {
        status(t()('build_needs_permission', { domain }), 'error');
        return build.state;
      }
      return build.begin({ description: $('be-build-description').value });
    }

    async function approve() {
      const { manifest } = build.state.draft;
      const hosts = manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));
      const parties = (manifest.third_parties || []).map((p) => `${p.domain} (${(Array.isArray(p.may) ? p.may : ['scripts']).join(', ')})`);
      const wanted = { origins: hosts.map((h) => `https://${h}/*`) };
      const granted = (await api.permissions.contains(wanted)) || (await api.permissions.request(wanted));
      if (!granted) {
        status(t()('adapters_needs_permission', { hosts: hosts.join(', ') }), 'error');
        return build.state;
      }
      return build.approve([...hosts, ...parties]);
    }

    return {
      /** Binds the page to `controller` (runner/build.js's), opened for tab `tabId`. */
      async open(controller, tabId, repair) {
        build = controller;
        $('be-build-start').addEventListener('click', () => start());
        $('be-build-send').addEventListener('click', () => build.send());
        $('be-build-confirm-yes').addEventListener('click', () => build.confirm());
        $('be-build-approve').addEventListener('click', () => approve());
        return build.open({ tabId, repair });
      },
      draw,
      start,
      approve,
    };
  }

  /** The controller's environment in a page of `root`'s (its background through messages). */
  function environment(root, onChange) {
    const ext = root.browser || root.chrome;
    const lib = root.IlContoRecipeAdapter;
    const names = ['outlinePage', 'shapeJson', 'requestPattern', 'checkShape', 'checkFixture'];
    const shape = lib && names.every((n) => typeof lib[n] === 'function') ? Object.fromEntries(names.map((n) => [n, lib[n]])) : null;
    return {
      async ask(message) {
        const answer = await ext.runtime.sendMessage(message);
        if (answer && answer.ok) return answer.value;
        const error = new Error((answer && answer.error && answer.error.message) || 'no answer');
        if (answer && answer.error) Object.assign(error, { code: answer.error.code, word: answer.error.word, params: answer.error.params });
        throw error;
      },
      shape,
      draft: root.IlContoDraft,
      ai: root.IlContoAi,
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => { root.setTimeout(resolve, ms); }),
      onChange,
    };
  }

  function start(root) {
    I18n.localize(root.document, I18n.here());
    const params = new URL(root.location.href).searchParams;
    const page = createPage(root.document, root.browser || root.chrome);
    const build = root.IlContoBuild.createBuild(environment(root, (state) => page.draw(state)));
    root.IlContoBuildPage = { page, build };
    // A draft the person leaves is dropped when the page closes (ADR-1180 decision 6).
    root.addEventListener('pagehide', () => build.close());
    page.open(build, Number(params.get('tab')), params.get('repair'));
  }

  return { STOPS, PHASES, shapeText, reviewLines, createPage, environment, start };
});
