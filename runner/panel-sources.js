// Il Conto extension: the side panel by source (the redesign of 2026-12-19,
// docs/superpowers/specs/2026-12-19-extension-ux-redesign.md, step 2).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One source at a time. The panel's home lists the person's sources, one
// line each with its state in an icon and words (never colour alone):
// running and for how long, waiting for the person, up next, else its last
// run in the shared pages' words; each opens that source's screen. Under
// them, Export all, where it goes and Add sources (Settings' own, opened by
// sidepanel/panel.js).
//
// A source's screen (`#be-source`) is about that source alone, named at
// its top with "All sources" to go back, and "n of m" while Export all runs
// several: now (what it reads now, from which day, the rows read so far and
// for how long, "Go to its tab" and Stop; waiting for the person, with "Go
// to its tab" and "Skip this one"; up next; else its one main action:
// "Export <name>", or, for a supported site that isn't a source yet, "Add
// and export" with a quiet "Just this once"), then its last run (the shared
// progress line with what the extension adds under it, else its last run
// and exports), and under it, from the adapter's last run in this browser,
// what the guard blocked: one muted folded line "Blocked as usual: N
// hosts", or a warning line for hosts its site script doesn't expect (none
// of its known blocked hosts, declared third parties or known page writes,
// and not blocked in its earlier runs here). Its history folds under them:
// "This tab now" (the tab's domains while it is on the source's site,
// ADR-1021), the last run's network, its earlier runs in one line each, and
// "Details of the site script"; then a way to manage it in Settings
// (Remove, Export everything again, its start page). The home and the
// screen have one status region each, which says what changed (never each
// second) and what failed of the person's last step.
//
// The panel follows the window's active tab (sidepanel/panel.js): its
// source's screen (or its supported site's, not yet a source), else home;
// while an export runs, the source waiting for the person, else the one
// running; once the person chose a screen, it stays until they go to
// another tab or another export starts. The pause's controls, the tab's
// domains, the fix of a repaired site script that arrived and "Repair this
// site script" (AI on) are on the screen of the tab's site only (ADR-1180,
// ADR-1181). Nothing of another source or site is on a screen.
(function (root, factory) {
  // runner/live-line.js loads before it, as runner/i18n.js does.
  const api = factory(root.IlContoI18n, root.IlContoLiveLine);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoPanelSources = api;
})(globalThis, (I18n, LiveLine) => {
  'use strict';

  /** A state's icon on its line (its words beside it): running, up next, waiting for you, then the shared tones. */
  const ICONS = { live: '●', next: '◌', you: '!', ok: '✓', warn: '!', error: '✕', pending: '●', none: '○' };
  /** A result still to come in the export going on. */
  const TO_GO = ['running', 'waiting'];
  /** What the screen says of a run whose adapter waits for the person in its tab, and how long without news before it may need them (runner/live-line.js). */
  const { NEEDS, QUIET_MS } = LiveLine;

  /** `ms` as minutes and seconds ("1:20"). */
  function minutes(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  /**
   * The tab's site script a screen (or the popup) is about, of those that
   * run (not replaced by a repair): a source first, else the one that ran
   * here last (its last export, or its last run in this browser, `kept`:
   * runner/activity.js's), else the first; one replaced alone, its own.
   * Null when none serves the tab (`tab.adapters`, the background's
   * `export-here-state`).
   */
  function leadOf(tab, kept = null) {
    const runnable = tab.adapters.filter((a) => !a.replaced_by);
    const ranAt = (a) => {
      const record = lastRecordOf(kept, a.id);
      return record === null ? -Infinity : Date.parse(record.ended);
    };
    const at = (a) => Math.max(a.last_run && a.last_run.at ? Date.parse(a.last_run.at) : -Infinity, ranAt(a));
    const ran = runnable.filter((a) => at(a) > -Infinity).sort((a, b) => at(b) - at(a));
    return runnable.find((a) => a.source) || ran[0] || runnable[0] || tab.adapters[0] || null;
  }

  /** How a source stands in the export shown (its result `r`, or none): running, waiting for you, up next, else idle. */
  function kindOf(r) {
    if (r === undefined) return 'idle';
    if (r.status === 'running') return 'running';
    if (r.waiting === true) return 'you';
    return r.status === 'waiting' ? 'next' : 'idle';
  }

  /** Of the adapters' kept runs (runner/activity.js's record, or null), adapter `id`'s last, ended (none while it runs, or before any). */
  function lastRecordOf(kept, id) {
    const record = kept && kept.runs ? kept.runs[id] : undefined;
    return record !== undefined && !record.live && record.ended ? record : null;
  }

  /**
   * What the guard blocked in adapter `id`'s last run in this browser
   * (ADR-1002, ADR-1037: the notice moved here, not dropped), drawn in
   * `doc` in words `t` from the kept runs `kept` (with runner/activity.js,
   * `activity`): one muted folded line, "Blocked as usual: N hosts", or a
   * warning for the hosts its site script doesn't expect, each host listed
   * under it with its note. Null when it blocked nothing. On the side
   * panel's screen of a source and in the popup over its site.
   */
  function blockedNode(doc, kept, id, t, activity) {
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    const record = lastRecordOf(kept, id);
    if (record === null || record.blocked.length === 0) return null;
    const before = activity.blockedBefore(kept.past ? kept.past[id] : []);
    const { usual, unexpected } = activity.blockedSplit(record, before);
    const warn = unexpected.length > 0;
    const key = warn ? 'screen_blocked_unexpected' : 'screen_blocked_usual';
    const summary = el('summary', { lang: t.langOf(`${key}_other`) },
      ...(warn ? [el('span', { class: 'be-blocked-icon', 'aria-hidden': 'true', text: '⚠ ' })] : []),
      el('span', { text: t.plural(key, warn ? unexpected.length : usual.length) }));
    const host = (e, isNew) => el('li', { class: isNew ? 'be-blocked-new' : '' }, el('span', { class: 'be-activity-host', text: e.host }),
      ...(typeof e.note === 'string' ? [el('span', { class: 'be-activity-what', text: ` (${e.note})` })] : []),
      ...(isNew ? [el('span', { class: 'be-tag', lang: t.langOf('screen_blocked_new'), text: t('screen_blocked_new') })] : []));
    return el('details', { class: `be-fold be-blocked ${warn ? 'be-blocked-warn' : 'be-blocked-usual'}`, id: 'be-screen-blocked' }, summary,
      el('ul', { class: 'be-notice-hosts', 'aria-label': t('pause_blocked_list') }, ...unexpected.map((e) => host(e, true)), ...usual.map((e) => host(e, false))),
      ...(warn && usual.length > 0 ? [el('p', { class: 'be-note', lang: t.langOf('screen_blocked_usual_other'), text: t.plural('screen_blocked_usual', usual.length) })] : []),
      el('p', { class: 'be-note', lang: t.langOf('screen_blocked_note'), text: t('screen_blocked_note') }));
  }

  /** "Reading in your tab": a run in the person's own tab says to keep that tab open, on its site (ADR-1002 decision 32), drawn in `doc` in words `t`. */
  function ownTabNote(doc, t) {
    const note = doc.createElement('p');
    note.setAttribute('class', 'be-note be-own-tab');
    note.setAttribute('data-line', 'own-tab');
    note.setAttribute('lang', t.langOf(LiveLine.OWN_TAB));
    note.textContent = t(LiveLine.OWN_TAB);
    return note;
  }

  /**
   * The panel's home and source screens in `doc`, over `env`: { page
   * (runner/export-page.js's), pages (the shared pages), pagesUi
   * (runner/source-pages-ui.js), activity (runner/activity.js), activityUi
   * (runner/activity-ui.js), network (its Network UI, in `#be-history-network`),
   * storage (`api.storage`), language() (the extension's words': the
   * browser's by default), now(), open(path) (an extension page in a tab),
   * since() (a check run's, runner/ai.js), save(name, files) (a zip) }.
   */
  function createPanelSources(doc, env) {
    const { page, pages, pagesUi, activity, activityUi } = env;
    const $ = (id) => doc.getElementById(id);
    const words = () => I18n.words(env.language ? env.language() : I18n.here());
    const language = () => pagesUi.languageOf();
    const clock = () => (env.now ? env.now() : Date.now());
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    /** A button saying `text` (in the words of `key`), doing `fn`. */
    const button = (text, fn, cls, key, props = {}) => {
      const b = el('button', { type: 'button', class: cls, lang: key === null ? language() : words().langOf(key), text, ...props });
      b.addEventListener('click', fn);
      return b;
    };
    /** `node` says `text` in `lang`, set only when it changed (nothing flickers, nothing is announced again). */
    function put(node, text, lang) {
      if (node.textContent !== text) node.textContent = text;
      if (node.getAttribute('lang') !== lang) node.setAttribute('lang', lang);
    }
    /** What a step of the person's failed: said where the page says its errors. */
    const failed = (error) => page.said(words().word(error));

    // What the page drew before these screens were made, if it did.
    let sources = page.sources || [];
    let state = page.state || null;
    let here = { tabId: null, url: null, adapters: [], ai: false, fixes: [] };
    /** followTab's asks so far: only the latest one's answer draws. */
    let asked = 0;
    let kept = null;
    /** The screen shown: a source's key (or a supported site's adapter's), null for home. */
    let current = null;
    /** Whether the person chose the screen since the last export started (then it stays), and whether one ran when last told. */
    let person = false;
    let wasRunning = false;
    /** Where the keyboard is: in the home's part or the screen's, as last told. */
    let focusedIn = null;
    /** What the screen's status region says for a moment (a fix chosen, a step that failed), until the screen changes: its words, their language, whether it failed. */
    let note = null;
    let noteLang = null;
    let noteError = false;
    /** Each fix's check, by the repair's id: its results once run (ADR-1181 decision 3). */
    const checked = new Map();
    for (const [id, part] of [['be-home', 'home'], ['be-source', 'source']]) {
      $(id).addEventListener('focusin', () => { focusedIn = part; });
    }

    /** Source or site script `key`'s result in the export shown, if it is in it. */
    const resultOf = (key) => (state === null ? undefined : state.results.find((r) => r.key === key));
    /** Its result while that export runs. */
    const liveOf = (key) => (state !== null && state.running ? resultOf(key) : undefined);

    /** What screen `key` is about: its source, the tab's site script of that key, its result; null when none is. */
    function subjectOf(key) {
      const source = sources.find((s) => s.key === key) || null;
      const adapter = here.adapters.find((a) => a.key === key) || null;
      const result = resultOf(key);
      if (source === null && adapter === null && result === undefined) return null;
      const id = source !== null && source.adapter_id ? source.adapter_id : adapter !== null ? adapter.id : key.slice(key.indexOf(':') + 1);
      const name = source !== null ? source.name : adapter !== null ? adapter.name : result.name;
      return { key, source, adapter, result: result || null, id, name };
    }

    /** Where an export from a screen sends: where Export all sends, as chosen in Settings › Updating (To Il Conto only while connected). */
    const destinations = () => page.chosen();

    // ---------- Home ----------

    /** The home's lines as drawn: the sources' keys and names, each line's parts. */
    let homeDrawn = null;

    /** Source `s`'s state on its line: its tone (the icon), words and their language. */
    function lineOf(s, t) {
      const r = liveOf(s.key);
      if (r !== undefined && r.status === 'running') {
        return ['live', t('home_running', { time: minutes(r.started_at ? clock() - Date.parse(r.started_at) : 0) }), t.langOf('home_running')];
      }
      if (r !== undefined && r.waiting === true) {
        const said = r.step_up === true ? 'sources_live_step_up' : typeof r.page === 'string' ? 'sources_live_page' : 'sources_live_sign_in';
        return ['you', t(said), t.langOf(said)];
      }
      if (r !== undefined && r.status === 'waiting') return ['next', t('sources_live_next'), t.langOf('sources_live_next')];
      const last = pages.lastRun(language(), runOfSource(s), pagesUi.timeZone());
      return [last.tone, last.text, language()];
    }

    /**
     * Source `s`'s last run: Il Conto's, else its adapter's last in this
     * browser (a run Il Conto never heard of: files saved, not connected),
     * as runner/background.js says the tab's site's.
     */
    function runOfSource(s) {
      if (s.row.last_run) return s.row.last_run;
      const record = lastRecord(s.adapter_id || s.key.slice(s.key.indexOf(':') + 1));
      return record !== null && record.outcome ? { at: record.ended, outcome: record.outcome.outcome, reason: record.outcome.reason } : null;
    }

    /** The home: a line per source (drawn again only when the sources change, their states set in place), and "build one" (AI on). */
    function drawHome() {
      const t = words();
      const keys = JSON.stringify(sources.map((s) => [s.key, s.name]));
      if (homeDrawn === null || homeDrawn.keys !== keys) {
        const parts = new Map();
        const items = sources.map((s) => {
          const icon = el('span', { class: 'be-home-icon', 'aria-hidden': 'true' });
          const said = el('span', { class: 'be-home-state' });
          const open = el('button', { type: 'button', class: 'be-home-source', 'data-key': s.key }, icon,
            el('span', { class: 'be-home-name', text: s.name }), said, el('span', { class: 'be-home-go', 'aria-hidden': 'true', text: '›' }));
          open.addEventListener('click', () => show(s.key, { person: true, focus: true }));
          parts.set(s.key, { open, icon, said });
          return el('li', { class: 'be-home-item' }, open);
        });
        $('be-home-list').replaceChildren(...items);
        homeDrawn = { keys, parts };
      }
      for (const s of sources) {
        const { open, icon, said } = homeDrawn.parts.get(s.key);
        const [tone, text, lang] = lineOf(s, t);
        put(said, text, lang);
        icon.textContent = ICONS[tone];
        open.setAttribute('class', `be-home-source be-tone-${tone}`);
      }
      // A site no site script serves, with AI on: "build one" (ADR-1180 decision 2), on the build page beside its tab.
      const build = here.ai && here.tabId !== null && here.adapters.length === 0;
      $('be-home-build').replaceChildren(...(build ? [button(t('here_build'), () => env.open(`runner/build.html?tab=${encodeURIComponent(here.tabId)}`), 'be-action-btn secondary', 'here_build', { id: 'be-build-one' })] : []));
    }

    // ---------- A source's screen ----------

    /** What the screen's parts were last drawn from, each drawn again only when it changed. */
    let nowFrom = null;
    let resultFrom = null;
    let pastFrom = null;
    /** The running source's two changing lines, as drawn. */
    let nowLines = null;

    /** What the status region says of running source `r`: what it reads now, from which day, and that it waits for the person in its tab (runner/live-line.js). */
    function runningText(r, t) {
      return LiveLine.nowText(r, t, clock(), (reading) => page.stepText(reading));
    }

    /** "Stop", quiet: nothing more of the export starts, what runs ends first (ADR-1351). */
    const stopButton = () => button(words()('sources_stop'), () => page.stopAll().catch(failed), 'be-action-btn be-quiet be-screen-stop', 'sources_stop', { 'aria-label': words()('sources_stop_label') });

    /** Runs `fn`, saying what failed where the page says its errors. */
    const tried = (fn) => async () => {
      page.said('');
      try {
        await fn();
      } catch (error) {
        failed(error);
      }
    };

    /** The ways on of the screen's subject when nothing of it runs: its one main action, and what only it has. */
    function idleParts(sub, t, out) {
      const { source, adapter } = sub;
      const busy = state !== null && state.running;
      // Only its result is left (a run of a site that is no longer the tab's): nothing to start here.
      if (source === null && adapter === null) return;
      if (adapter !== null && adapter.replaced_by) {
        out.push(el('p', { class: 'be-note', lang: t.langOf('here_replaced'), 'data-line': 'replaced', text: t('here_replaced') }));
        return;
      }
      const to = destinations();
      if (source === null) {
        // A supported site that isn't a source yet (the user's choice of 2026-12-19): add it and export now, or just this once.
        out.push(el('p', { class: 'be-note', lang: t.langOf('screen_not_source'), text: t('screen_not_source', { name: sub.name }) }));
        const add = button(t('screen_add_and_export'), tried(() => addAndExport(adapter)), 'be-action-btn primary', 'screen_add_and_export', { id: 'be-screen-go', 'aria-label': t('screen_add_and_export_label', { name: sub.name }) });
        const once = button(t('screen_just_once'), () => page.exportHere({ tabId: here.tabId, adapter: { kind: adapter.kind, id: adapter.id }, ...destinations() }), 'be-action-btn be-quiet', 'screen_just_once', { id: 'be-screen-once', 'aria-label': t('screen_just_once_label', { name: sub.name }) });
        add.disabled = busy;
        once.disabled = busy;
        out.push(add, el('div', { class: 'be-screen-quiet' }, once));
      } else {
        const go = button(t('screen_export', { name: sub.name }), tried(() => page.exportThese([sub.key], destinations())), 'be-action-btn primary', 'screen_export', { id: 'be-screen-go' });
        go.disabled = busy;
        out.push(go);
        // "Sign in" after a run that ended signed out, as its row has it (usability finding #22).
        const row = pages.sourceRow(language(), source.row, pagesUi.timeZone(), { context: 'extension' });
        if (row.signIn) out.push(button(row.signIn.label, () => page.signIn(sub.key), 'be-action-btn secondary', null, { lang: language(), id: 'be-screen-sign-in', 'aria-label': `${row.signIn.label}: ${sub.name}` }));
      }
      const where = to.ilconto && to.files ? 'screen_goes_both' : to.ilconto ? 'screen_goes_ilconto' : 'screen_goes_files';
      // Where it goes, with "Change" there (Settings › Updating, as the home's line has it): no trip to the home first.
      const goes = el('span', { class: 'be-screen-goes', lang: t.langOf(busy ? 'screen_busy' : where), text: t(busy ? 'screen_busy' : where) });
      const change = busy ? [] : [el('span', { text: ' ' }), button(t('home_goes_change'), () => env.open('runner/settings.html#updating'), 'be-link', 'home_goes_change', { id: 'be-screen-change', 'aria-label': t('home_goes_change_label') })];
      out.push(el('p', { class: 'be-note be-goes-line' }, goes, ...change));
      // A store's first export to Il Conto: where it starts, before it runs.
      const start = to.ilconto ? page.startText((source || adapter).start, sub.name) : null;
      if (start !== null) out.push(el('p', { class: 'be-note', 'data-line': 'start', lang: t.langOf(start[1]), text: start[0] }));
      // What its last run read and Il Conto didn't take, kept here: "Send again", without reading the site again.
      const unsent = (source || adapter).unsent;
      if (unsent) out.push(page.unsentNote(unsent), page.sendAgainButton({ key: sub.key, name: sub.name }));
    }

    /** What only the tab's site has on its screen: "Repair this site script" (AI on), a fix that arrived, its other site scripts. */
    function tabParts(sub, t, out) {
      const changedSite = (run) => Boolean(run) && (run.outcome === 'site_changed' || run.reason === 'site_changed');
      if (here.ai && sub.adapter && changedSite(sub.adapter.last_run)) {
        out.push(button(t('here_repair'), () => env.open(`runner/build.html?tab=${encodeURIComponent(here.tabId)}&repair=${encodeURIComponent(sub.adapter.id)}`), 'be-action-btn secondary', 'here_repair', { 'data-action': 'repair', 'aria-label': t('here_repair_label', { name: sub.name }) }));
      }
      for (const f of here.fixes.filter((x) => x.id === sub.id || x.original === sub.id)) out.push(fixBlock(t, f));
      // Several site scripts for this site: each its own screen (the redesign's "a choice in its menu").
      const others = here.adapters.filter((a) => a.key !== sub.key);
      if (others.length > 0) {
        out.push(el('p', { class: 'be-note be-screen-others', lang: t.langOf('screen_others') }, el('span', { text: `${t('screen_others')} ` }),
          ...others.map((a) => button(a.name, () => show(a.key, { person: true, focus: true }), 'be-link', null, { lang: language(), 'data-key': a.key }))));
      }
    }

    /**
     * Il Conto's own fix of a repaired site script arrived (ADR-1181
     * decision 3), or its own version of one the person submitted
     * (`accepted`, ADR-1183 decision 6): check it on this page, then choose,
     * the fix the default once its check passed. One only listed in Il
     * Conto's catalogue is added there first.
     */
    /** A fix's check holds for that fix only: another version, or the one accepted from a submission, is checked again. */
    const fixKey = (f) => JSON.stringify([f.id, f.version, f.accepted || null]);

    function fixBlock(t, f) {
      const arrived = f.accepted ? t(f.accepted === 'listed' ? 'here_accepted_listed' : 'here_accepted_arrived', { name: f.original_name, version: f.version }) : t('here_fix_arrived', { name: f.original_name, version: f.version });
      const box = el('div', { class: 'be-confirm be-fix', 'data-fix': f.id }, el('p', { class: 'be-note', text: arrived }));
      const act = (name, text, cls, fn) => {
        const b = el('button', { class: `be-action-btn ${cls}`, type: 'button', 'data-action': name, text });
        b.addEventListener('click', fn);
        return b;
      };
      if (f.accepted === 'listed') {
        box.appendChild(act('fix-catalogue', t('here_accepted_open'), 'secondary', () => env.open('runner/catalogue.html')));
        return box;
      }
      const result = checked.get(fixKey(f));
      if (result === undefined) {
        box.appendChild(act('fix-check', t('here_fix_check'), 'secondary', () => checkFix(f)));
        return box;
      }
      box.appendChild(el('p', { class: 'be-note', 'data-line': 'fix-result', text: result.ok ? t('here_fix_passed') : t('here_fix_failed', { outcome: result.outcome }) }));
      const official = act('fix-official', t(f.accepted ? 'here_accepted_use_official' : 'here_fix_use_official'), 'secondary', () => choose(f, 'official'));
      const repair = act('fix-keep', t(f.accepted ? 'here_accepted_keep_copy' : 'here_fix_keep_repair'), 'secondary', () => choose(f, 'repair'));
      // The default first: the fix when its check passed, else the repair.
      if (result.ok) box.append(official, repair);
      else box.append(repair, official);
      return box;
    }

    async function checkFix(f) {
      say(words()('here_fix_checking', { name: f.original_name }));
      try {
        checked.set(fixKey(f), await page.ask({ action: 'repair-check', id: f.id, tabId: here.tabId, since: env.since() }));
      } catch (error) {
        say(words().word(error), { error: true });
        return;
      }
      nowFrom = null;
      draw();
    }

    async function choose(f, keep) {
      try {
        const done = await page.ask({ action: 'repair-choose', id: f.id, keep });
        // The copy removed, its screen goes with it: the tab's own screen (Il Conto's one) says so, even when the person chose the copy's.
        if (done.removed) person = false;
        if (done.removed) await env.save(`${f.id}.zip`, { ...done.files, ...done.adapter });
      } catch (error) {
        say(words().word(error), { error: true });
        return;
      }
      checked.delete(fixKey(f));
      await refreshHere();
      const said = f.accepted ? (keep === 'official' ? 'here_accepted_chose_official' : 'here_accepted_chose_copy') : (keep === 'official' ? 'here_fix_chose_official' : 'here_fix_chose_repair');
      say(words()(said, { name: f.original_name }));
    }

    /** "Add and export": the tab's site script a source on this tab's page, then exported now as one. */
    async function addAndExport(adapter) {
      await page.ask({ action: 'export-source-add', adapter: { kind: adapter.kind, id: adapter.id }, url: here.url });
      await page.loadSources();
      await refreshHere();
      await page.exportThese([adapter.key], destinations());
    }

    /** The screen's status region says `text` for a moment (until the screen shows another subject). */
    function say(text, { lang = words().lang, error = false } = {}) {
      note = text === '' ? null : text;
      noteLang = lang;
      noteError = error && note !== null;
      if (current !== null) drawScreen();
    }

    /**
     * The page's status region is the one of the screen shown (the
     * redesign's constraints: one per screen): the home's, or the source's
     * screen's, where what failed stays in sight.
     */
    function status({ text, lang, error }) {
      if (current !== null) {
        say(text, { lang, error });
        return;
      }
      const home = $('be-home-status');
      put(home, text, lang);
      home.setAttribute('class', error && text ? 'be-status error' : 'be-status');
    }

    /**
     * The screen's now: drawn again only when how the subject stands
     * changed (a button the person is on keeps its focus), its status line
     * and the running source's rows and time set in place.
     */
    function drawNow(sub, t) {
      const r = liveOf(sub.key);
      const kind = kindOf(r);
      const onTab = sub.adapter !== null;
      const from = JSON.stringify([sub.key, kind, kind === 'idle' ? [sub.source, sub.adapter, state !== null && state.running, page.connected, destinations(), onTab && [here.ai, here.fixes, [...checked]]] : [Number.isInteger(r.tab_id), r.waiting, LiveLine.inOwnTab(r), r.step_up, r.page]]);
      const status = $('be-screen-status');
      if (from !== nowFrom) {
        nowFrom = from;
        nowLines = null;
        const out = [];
        if (kind === 'running') {
          nowLines = { read: el('p', { class: 'be-now-read' }) };
          // "Reading in your tab": its own tab must stay open, on its site, until the run ends.
          out.push(nowLines.read, ...(LiveLine.inOwnTab(r) ? [ownTabNote(doc, t)] : []), el('div', { class: 'be-now-actions' }, ...(Number.isInteger(r.tab_id) ? [page.goButton(r)] : []), stopButton()));
        } else if (kind === 'you') {
          // Waiting for a page of its site: "Open <page>" first, its press loading it in that tab.
          const opens = typeof r.page === 'string' ? page.openPageButton(r) : null;
          const go = page.goButton(r);
          (opens || go).setAttribute('class', 'be-action-btn primary');
          const first = opens !== null ? [opens] : Number.isInteger(r.tab_id) ? [go] : [];
          const more = opens !== null && Number.isInteger(r.tab_id) ? [go] : [];
          out.push(...first, el('div', { class: 'be-now-actions' }, ...more, ...(r.step_up === true ? [page.retryButton(r)] : []), page.skipButton(r), stopButton()));
        } else if (kind === 'next') {
          out.push(el('div', { class: 'be-now-actions' }, stopButton()));
        } else {
          idleParts(sub, t, out);
        }
        if (onTab) tabParts(sub, t, out);
        $('be-now').replaceChildren(...out);
      }
      // The one status region: what changed, in words (never the clock's ticks).
      let text = '';
      let lang = t.lang;
      if (kind === 'running') text = runningText(r, t);
      else if (kind === 'you') text = t('screen_waiting', { what: t.word(r.detail) });
      else if (kind === 'next') text = t('screen_next', { n: state.results.indexOf(r) + 1, total: state.results.length });
      else if (sub.result !== null && !TO_GO.includes(sub.result.status)) {
        // Ended in the export shown: its line, said once (the result below shows it).
        const line = page.progressOf(state).lines[state.results.indexOf(sub.result)];
        [text, lang] = [`${sub.name}: ${line.text}`, language()];
      }
      if (note !== null) [text, lang] = [note, noteLang];
      put(status, text, lang);
      let cls = kind === 'idle' && note === null ? 'be-now-line be-sr-only' : 'be-now-line';
      if (noteError) cls = 'be-now-line be-now-error';
      status.setAttribute('class', cls);
      if (nowLines !== null) {
        const rows = r.reading ? r.reading.rows : 0;
        const read = rows > 0 ? t.plural('pinned_read', rows) : t('pinned_read_none');
        put(nowLines.read, `${read} · ${page.elapsed(r)}`, t.langOf('pinned_read_none'));
      }
    }

    /** The adapter's last run in this browser, ended (none while it runs, or before any). */
    function lastRecord(id) {
      return lastRecordOf(kept, id);
    }

    /**
     * Its last run: in the export shown and ended, the shared progress line
     * with what the extension adds under it (what Il Conto did, Review in Il
     * Conto, Report, Export again, Save files, Details); else its last run
     * and when it last reached each destination. Then what was blocked.
     */
    function drawResult(sub, t) {
      const r = sub.result;
      const ended = r !== null && !TO_GO.includes(r.status);
      const record = lastRecord(sub.id);
      // An ended result as the page draws its line (what may be done of a changed site comes later, page.resultFrom).
      const from = JSON.stringify([sub.key, ended ? [page.resultFrom(r), state.results.indexOf(r), page.url] : null, sub.source && [sub.source.row.last_run, sub.source.last, sub.source.again], sub.adapter && sub.adapter.last_run, record && [record.started, record.blocked], kept && kept.past ? kept.past[sub.id] : null]);
      if (from === resultFrom) return;
      resultFrom = from;
      const out = [];
      if (ended) {
        const line = page.progressOf(state).lines[state.results.indexOf(r)];
        out.push(el('ul', { class: 'be-adapter-list be-screen-line' }, pagesUi.progressLineNode(doc, line, { lang: language(), ilconto: page.url, extra: page.resultExtra(r) })));
      } else {
        const run = sub.source !== null ? runOfSource(sub.source) : sub.adapter !== null ? sub.adapter.last_run : null;
        const last = pages.lastRun(language(), run, pagesUi.timeZone());
        out.push(el('p', { class: `be-adapter-meta be-source-last be-tone-${last.tone}`, lang: language(), 'data-line': '', text: last.text }));
        // Where it last reached, in agreement with the run just above it (a wait shows its last ended run, not "Not exported yet" under "complete").
        if (sub.source !== null) out.push(el('p', { class: 'be-note', lang: t.langOf('sources_last_none'), text: page.lastText(sub.source.last, { run, again: sub.source.again === true }) }));
      }
      const blocked = blockedNode(doc, kept, sub.id, t, activity);
      if (blocked !== null) out.push(blocked);
      $('be-result').replaceChildren(...out);
    }

    /** Its history: this tab's domains (the tab's site only), the last run's network, its earlier runs, Details. */
    function drawHistory(sub, t) {
      $('be-tab-now').hidden = sub.adapter === null;
      if (env.network) env.network.select((all) => activityUi.runsOf(all, [sub.id]), t('screen_history_none'));
      const past = kept && kept.past ? kept.past[sub.id] || [] : [];
      const from = JSON.stringify([sub.id, past, t.lang]);
      if (from === pastFrom) return;
      pastFrom = from;
      const day = new Intl.DateTimeFormat(language(), { dateStyle: 'medium', timeStyle: 'short', timeZone: pagesUi.timeZone() });
      const items = past.map((p) => {
        const outcome = activityUi.outcomeOf({ live: false, outcome: p.outcome });
        const counts = t('screen_past_counts', { reached: p.contacted, blocked: p.blocked.length });
        const odd = p.unexpected > 0 ? ` · ${t.plural('screen_blocked_unexpected', p.unexpected)}` : '';
        return el('li', { class: `be-past-run be-outcome-${outcome.tone}`, text: `${day.format(new Date(p.started))}: ${outcome.text} · ${counts}${odd}` });
      });
      $('be-past-title').hidden = items.length === 0;
      $('be-past').replaceChildren(...items);
    }


    /** The screen of `current`, or the home when it is about nothing any more (a source removed, a tab gone). */
    function drawScreen() {
      const sub = subjectOf(current);
      if (sub === null) {
        go(null, false);
        return;
      }
      const t = words();
      const r = liveOf(sub.key);
      const several = r !== undefined && state.results.length > 1;
      put($('be-screen-of'), several ? t('screen_of', { n: state.results.indexOf(r) + 1, total: state.results.length }) : '', t.langOf('screen_of'));
      put($('be-screen-name'), sub.name, language());
      $('be-screen-pause').hidden = sub.adapter === null;
      drawNow(sub, t);
      drawResult(sub, t);
      drawHistory(sub, t);
      // Remove it, export everything again, its start page: in Settings › Sources (sidepanel/panel.js opens it).
      $('be-screen-manage-row').hidden = sub.source === null;
    }

    /** The screen shown, or the home, as things are now. */
    function draw() {
      drawHome();
      if (current !== null) drawScreen();
    }

    /**
     * Shows screen `key` (null: the home), drawn; the keyboard on its name
     * when asked (`focus`), or when it was on the screen that went.
     */
    function go(key, focus) {
      const was = current;
      const moved = key !== was;
      current = key;
      if (moved) {
        nowFrom = null;
        resultFrom = null;
        pastFrom = null;
        note = null;
        noteError = false;
        put($('be-home-status'), '', words().lang);
      }
      $('be-home').hidden = key !== null;
      $('be-source').hidden = key === null;
      draw();
      const away = moved && focusedIn !== null && focusedIn !== (key === null ? 'home' : 'source');
      if (key !== null && (focus || away)) $('be-screen-name').focus();
      if (key === null && (focus || away)) {
        const line = homeDrawn.parts.get(was);
        if (line !== undefined) line.open.focus();
      }
    }

    /** The person (`person`) or the panel shows screen `key` (null: home). */
    function show(key, { person: chose = false, focus = false } = {}) {
      if (chose) person = true;
      go(key, focus);
    }

    /** While an export runs (and the person didn't choose since it started): the source waiting for them, else the one running. */
    function follow() {
      if (person || state === null || !state.running) return;
      const r = state.results.find((x) => x.waiting === true) || state.results.find((x) => x.status === 'running');
      if (r !== undefined && r.key !== current) go(r.key, false);
    }

    /** `url`'s host; null when it has none (a tab not on a page yet). */
    function hostOf(url) {
      try {
        return new URL(url).hostname || null;
      } catch {
        return null;
      }
    }

    /** The tab followed's site again (a source added, a fix chosen). */
    async function refreshHere() {
      if (here.tabId !== null) await followTab(here.tabId);
    }

    /**
     * Follows tab `tabId` (null: none): what serves its site, then, unless
     * the person chose a screen (`activated`: they went to that tab, which
     * counts as choosing it; or the tab went to another site than the one
     * of the screen shown, not a page of it loading)
     * or an export runs, its site's screen, else the home. `stay`: the
     * panel came back to that tab from a page it opened (Settings, Details,
     * Il Conto's review) or a tab that closed: the screen shown stays
     * (sidepanel/panel.js). Asked again meanwhile, for that tab or another:
     * only the latest ask's answer draws (Firefox's tag gate of 2027-01-01: the
     * ask at a new address answered last, with the site before, and the panel
     * went back to that site's screen after the page's own had drawn the home).
     */
    async function followTab(tabId, { activated = false, stay = false } = {}) {
      const before = here.tabId === tabId ? { keys: here.adapters.map((a) => a.key), host: hostOf(here.url) } : { keys: [], host: null };
      here = { ...here, tabId };
      const ask = ++asked;
      let got = { tabId, url: null, adapters: [], ai: false, fixes: [] };
      if (tabId !== null) got = await page.ask({ action: 'export-here-state', tabId }).catch(() => got);
      if (ask !== asked) return here;
      here = { ai: false, fixes: [], ...got, tabId };
      const host = hostOf(here.url);
      const left = before.keys.includes(current) && !here.adapters.some((a) => a.key === current) && host !== null && host !== before.host;
      if (activated || left) person = false;
      if (!stay && !person && !(state !== null && state.running)) {
        const lead = leadOf(here, kept);
        go(lead === null ? null : lead.key, false);
      } else {
        follow();
        draw();
      }
      return here;
    }

    page.onSources((list) => {
      sources = list;
      draw();
    });
    // Where a screen's Export sends follows Settings › Updating: said again when it changes, or the connection does.
    page.onSteps(() => draw());
    page.setStatus(status);
    page.onState((next) => {
      const was = wasRunning;
      wasRunning = next.running === true;
      state = next;
      // Another export started: the panel follows it; one ended: its screen stays, the result on it.
      if (!was && wasRunning) person = false;
      if (was && !wasRunning) person = true;
      follow();
      draw();
    });
    // The tab's site's last run moves once an export ends.
    page.onEnded(() => refreshHere());
    // The adapters' kept runs: what each blocked, its earlier runs.
    if (env.storage) {
      env.storage.local.get(activity.KEY).then((got) => {
        kept = got[activity.KEY] || null;
        draw();
      }, () => null);
      env.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !Object.prototype.hasOwnProperty.call(changes, activity.KEY)) return;
        kept = changes[activity.KEY].newValue || null;
        draw();
      });
    }
    $('be-back').addEventListener('click', () => show(null, { person: true, focus: true }));
    $('be-script-details').addEventListener('click', () => {
      const sub = subjectOf(current);
      return page.openDetails(sub.source || { adapter_id: sub.id });
    });

    return {
      show,
      followTab,
      destinations,
      draw,
      get current() {
        return current;
      },
      get here() {
        return here;
      },
    };
  }

  return { ICONS, TO_GO, NEEDS, QUIET_MS, minutes, leadOf, kindOf, lastRecordOf, blockedNode, ownTabNote, createPanelSources };
});
