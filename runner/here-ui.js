// Il Conto extension: "On this site", at the top of the side panel (ADR-1002
// decision 28; the user's request of 2026-11-29: "if I'm on the website I
// cannot run an export using the side panel").
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The export part of the panel's one "On this site" block (Design D,
// decided with the user 2026-11-29), under the pause's controls. For the
// window's active tab: each bundled or installed adapter that serves
// its site, by name, whether it is one of the person's sources, and its last
// run (its source's, else its last run's in this browser, in the shared
// pages' words), with "Export now" (to Il Conto and/or files, chosen here
// with the shared pages' words: it runs on that tab as it is, never
// navigating it, and is followed in the panel's progress and Network as any
// export is; the site needn't be a source) and, when it isn't a source yet,
// "Add as a source" (its page this tab's, so "Export all" exports it next
// time). Off a supported site it says so. Under it, while other tabs of the
// window are on supported sites no source covers yet, "Add every supported
// site open in this window" adds each with its tab's page in one click
// (ADR-1350). Its own words are the extension's tables' (runner/i18n.js),
// in the page's language.
//
// With AI on (ADR-1180 decision 2; off, none of this shows): "This site has
// no adapter: build one" on a site no adapter serves, and "Repair this
// adapter" on one whose last run ended as a changed site, each opening the
// build page beside the tab (runner/build.html). An adapter the person's
// repair replaces says "Replaced by your repair" (ADR-1181 decision 2); when
// Il Conto's own fix of it arrives, the block asks which to keep, after the
// fix's check on this page, defaulting to the fix if it passed (decision 3):
// choosing it saves the repair's files as a zip first.
(function (root, factory) {
  const api = factory(root.IlContoI18n);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoHereUi = api;
})(globalThis, (I18n) => {
  'use strict';

  /**
   * The block in `host` of `doc`, over the extension's `api` and `env`:
   * { page (runner/export-page.js's), pages (the shared pages), pagesUi
   * (runner/source-pages-ui.js), timeZone(), language() (the extension's
   * words': the browser's by default), open(path) (an extension page in a
   * tab), since() (a check run's, runner/ai.js), save(name, files) (a zip) }.
   * `show(tabId)` draws it for that tab (null: none), answering what it drew.
   */
  function createHere(doc, host, env) {
    const { page, pages, pagesUi } = env;
    const language = () => pagesUi.languageOf();
    const words = () => I18n.words(env.language ? env.language() : I18n.here());
    const el = (tag, props = {}, ...kids) => {
      const node = doc.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v);
      }
      for (const kid of kids) node.appendChild(kid);
      return node;
    };
    const status = el('p', { class: 'be-note', id: 'be-here-status', role: 'status', 'aria-live': 'polite' });
    // The choice, kept as the person leaves it while the block is drawn again; until they do, Export
    // all's (`env.outputs`, kept for the panel and the sources page), else Il Conto once connected (the
    // operator's finding of 2026-12-19: "Export now" sent a connected person's run to files alone, so
    // Il Conto never got it).
    const chosen = { ilconto: null, files: null };
    /** Where "Export now" sends, as chosen here, else as Export all does, else to Il Conto when connected (else files). */
    function destinations() {
      const outputs = env.outputs || page.outputs;
      const kept = outputs ? outputs.get() : null;
      const pick = (name, fallback) => (chosen[name] !== null ? chosen[name] : kept && typeof kept[name] === 'boolean' ? kept[name] : fallback);
      const ilconto = page.connected && pick('ilconto', true);
      return { ilconto, files: pick('files', !ilconto) };
    }
    let shown = null;
    let tabId = null;
    /** Each adapter's "Export now" as last drawn, by its source key. */
    let buttons = new Map();

    /** One destination's box (`box`) and its row (`node`), in the shared words. */
    function choice(name) {
      const id = `be-here-to-${name}`;
      const box = el('input', { type: 'checkbox', id, 'aria-describedby': `${id}-hint` });
      box.checked = destinations()[name];
      box.addEventListener('change', () => {
        chosen[name] = box.checked;
        draw(shown);
        doc.getElementById(id).focus();
      });
      const hint = el('p', { class: 'be-note', id: `${id}-hint`, text: pages.say(language(), `outputsChoice.${name}Hint`) });
      const node = el('div', { class: 'be-output' }, box,
        el('label', { for: id, id: `${id}-label`, text: pages.say(language(), `outputsChoice.${name}`) }),
        hint);
      return { box, node, hint };
    }

    /** "Repair this adapter" is offered after a run that ended as a changed site. */
    const changedSite = (run) => Boolean(run) && (run.outcome === 'site_changed' || run.reason === 'site_changed');
    const openBuild = (repair) => env.open(`runner/build.html?tab=${encodeURIComponent(shown.tabId)}${repair ? `&repair=${encodeURIComponent(repair)}` : ''}`);
    /** Each fix's check, by the repair's id: its results once run. */
    const checked = new Map();

    /**
     * Il Conto's own fix of a repaired adapter arrived (ADR-1181 decision 3),
     * or its own version of one the person submitted (`accepted`, ADR-1183
     * decision 6): check it, then choose. One only listed in Il Conto's
     * catalogue is added there first.
     */
    function fixBlock(t, f) {
      const arrived = f.accepted ? t(f.accepted === 'listed' ? 'here_accepted_listed' : 'here_accepted_arrived', { name: f.original_name, version: f.version }) : t('here_fix_arrived', { name: f.original_name, version: f.version });
      const box = el('div', { class: 'be-confirm be-fix', 'data-fix': f.id }, el('p', { class: 'be-note', text: arrived }));
      if (f.accepted === 'listed') {
        const add = el('button', { class: 'be-action-btn primary', type: 'button', 'data-action': 'fix-catalogue', text: t('here_accepted_open') });
        add.addEventListener('click', () => env.open('runner/catalogue.html'));
        box.appendChild(add);
        return box;
      }
      const result = checked.get(f.id);
      if (result === undefined) {
        const check = el('button', { class: 'be-action-btn primary', type: 'button', 'data-action': 'fix-check', text: t('here_fix_check') });
        check.addEventListener('click', () => checkFix(f));
        box.appendChild(check);
        return box;
      }
      box.appendChild(el('p', { class: 'be-note', 'data-line': 'fix-result', text: result.ok ? t('here_fix_passed') : t('here_fix_failed', { outcome: result.outcome }) }));
      const official = el('button', { class: `be-action-btn ${result.ok ? 'primary' : 'secondary'}`, type: 'button', 'data-action': 'fix-official', text: t(f.accepted ? 'here_accepted_use_official' : 'here_fix_use_official') });
      const repair = el('button', { class: `be-action-btn ${result.ok ? 'secondary' : 'primary'}`, type: 'button', 'data-action': 'fix-keep', text: t(f.accepted ? 'here_accepted_keep_copy' : 'here_fix_keep_repair') });
      official.addEventListener('click', () => choose(f, 'official'));
      repair.addEventListener('click', () => choose(f, 'repair'));
      // The default first: the fix when its check passed, else the repair.
      if (result.ok) box.append(official, repair);
      else box.append(repair, official);
      return box;
    }

    async function checkFix(f) {
      status.textContent = words()('here_fix_checking', { name: f.original_name });
      try {
        checked.set(f.id, await page.ask({ action: 'repair-check', id: f.id, tabId: shown.tabId, since: env.since() }));
      } catch (error) {
        status.textContent = words().word(error);
        return;
      }
      draw(shown);
    }

    async function choose(f, keep) {
      try {
        const done = await page.ask({ action: 'repair-choose', id: f.id, keep });
        if (done.removed) await env.save(`${f.id}.zip`, { ...done.files, ...done.adapter });
      } catch (error) {
        status.textContent = words().word(error);
        return;
      }
      checked.delete(f.id);
      await show(shown.tabId);
      const said = f.accepted ? (keep === 'official' ? 'here_accepted_chose_official' : 'here_accepted_chose_copy') : (keep === 'official' ? 'here_fix_chose_official' : 'here_fix_chose_repair');
      status.textContent = words()(said, { name: f.original_name });
    }

    function draw(state) {
      const t = words();
      // A part of the panel's one "On this site" block, under the pause (Design D, 2026-11-29).
      const head = el('h3', { class: 'be-section-title' }, el('span', { id: 'be-here-title', text: t('here_title') }));
      const section = el('section', { class: 'be-here be-subsection', id: 'be-here', 'aria-labelledby': 'be-here-title', lang: t.langOf('here_title') }, head);
      if (state.adapters.length === 0) {
        const none = el('p', { class: 'be-note', id: 'be-here-none' });
        I18n.note(doc, none, t('here_none'), t.lang, 'here_none');
        section.appendChild(none);
        if (state.ai && state.tabId !== null) {
          const build = el('button', { class: 'be-action-btn secondary', type: 'button', id: 'be-here-build', text: t('here_build') });
          build.addEventListener('click', () => openBuild(null));
          section.appendChild(build);
        }
      } else {
        const list = el('ul', { class: 'be-adapter-list', id: 'be-here-list', 'aria-labelledby': 'be-here-title' });
        buttons = new Map();
        // One primary (the usability review of 2026-12-11): the first source's Export now; with none a
        // source yet, the first adapter's Add as a source. Every other action secondary.
        const runnable = state.adapters.filter((a) => !a.replaced_by);
        const lead = runnable.find((a) => a.source) || null;
        const adding = lead === null ? runnable.find((a) => !a.source) || null : null;
        for (const a of state.adapters) {
          const last = pages.lastRun(language(), a.last_run, env.timeZone()).text;
          const exportNow = el('button', { class: `be-action-btn ${a === lead ? 'primary' : 'secondary'}`, type: 'button', 'aria-label': t('here_export_label', { name: a.name }), text: t('here_export_now') });
          exportNow.addEventListener('click', () => exportIt(a));
          buttons.set(a.key, exportNow);
          if (a.replaced_by) {
            // Its repair runs in its place: listed, not run.
            list.appendChild(el('li', { class: 'be-adapter-item', 'data-key': a.key },
              el('p', { class: 'be-adapter-name', text: a.name }),
              el('p', { class: 'be-note', 'data-line': 'replaced', text: t('here_replaced') })));
            continue;
          }
          const item = el('li', { class: 'be-adapter-item', 'data-key': a.key },
            el('p', { class: 'be-adapter-name', text: a.name }),
            el('p', { class: 'be-note', text: a.source ? t('here_source') : t('here_not_source') }),
            el('p', { class: 'be-note', text: last }));
          // A store's first export to Il Conto: where it starts, before it runs.
          const start = destinations().ilconto && page.startText ? page.startText(a.start, a.name) : null;
          if (start !== null) item.appendChild(el('p', { class: 'be-note', 'data-line': 'start', lang: t.langOf(start[1]), text: start[0] }));
          item.appendChild(exportNow);
          // What its last run read and Il Conto didn't take, kept here: "Send again", without reading the site again.
          if (a.unsent && page.unsentNote) item.append(page.unsentNote(a.unsent), page.sendAgainButton(a));
          if (state.ai && changedSite(a.last_run)) {
            const repair = el('button', { class: 'be-action-btn secondary', type: 'button', 'data-action': 'repair', 'aria-label': t('here_repair_label', { name: a.name }), text: t('here_repair') });
            repair.addEventListener('click', () => openBuild(a.id));
            item.appendChild(repair);
          }
          if (!a.source) {
            const add = el('button', { class: `be-action-btn ${a === adding ? 'primary' : 'secondary'}`, type: 'button', 'aria-label': t('here_add_label', { name: a.name }), text: t('here_add') });
            add.addEventListener('click', () => addIt(a));
            item.appendChild(add);
          }
          list.appendChild(item);
        }
        const [ilconto, files] = [choice('ilconto'), choice('files')];
        ilconto.box.disabled = !page.connected;
        if (!page.connected) {
          // Off: says why, and where it is turned on.
          ilconto.hint.textContent = t('sources_connect_first');
          ilconto.hint.setAttribute('lang', t.langOf('sources_connect_first'));
        }
        section.appendChild(list);
        section.appendChild(el('fieldset', { class: 'be-outputs', 'aria-labelledby': 'be-here-title' }, ilconto.node, files.node));
      }
      for (const f of state.fixes || []) section.appendChild(fixBlock(t, f));
      openSites(t, section, state.open_sites || { sites: [], several: 0 }, state.tabId);
      section.appendChild(status);
      host.replaceChildren(section);
      return section;
    }

    /**
     * "Add every supported site open in this window" (ADR-1350), when a tab
     * other than this one is on one: the active tab's alone has its own
     * "Add as a source". A site several adapters serve is said, to choose
     * in "Add sources".
     */
    function openSites(t, section, open, tabId) {
      if (open.sites.some((site) => site.tabId !== tabId)) {
        const all = el('button', { class: 'be-action-btn secondary', type: 'button', id: 'be-here-add-open', lang: t.langOf('here_add_open_other'), text: t.plural('here_add_open', open.sites.length) });
        all.addEventListener('click', () => addOpen(open.sites));
        section.appendChild(all);
      }
      if (open.several > 0) section.appendChild(el('p', { class: 'be-note', id: 'be-here-several', lang: t.langOf('here_open_several_other'), text: t.plural('here_open_several', open.several) }));
    }

    async function addOpen(sites) {
      let added = 0;
      try {
        page.said('');
        for (const site of sites) {
          await page.ask({ action: 'export-source-add', adapter: { kind: site.kind, id: site.id }, url: site.url });
          added += 1;
        }
      } catch (error) {
        page.said(words().word(error));
      }
      await page.loadSources();
      await show(shown.tabId);
      if (added > 0) status.textContent = words().plural('sources_added_n', added);
    }

    async function show(id) {
      tabId = id;
      if (id === null || id === undefined) {
        shown = { tabId: null, url: null, host: null, adapters: [] };
      } else {
        try {
          shown = await page.ask({ action: 'export-here-state', tabId: id });
        } catch {
          shown = { tabId: id, url: null, host: null, adapters: [] };
        }
        // Another tab was followed meanwhile: its own answer draws.
        if (tabId !== id) return shown;
      }
      draw(shown);
      return shown;
    }

    async function exportIt(a) {
      status.textContent = words()('here_started', { name: a.name });
      await page.exportHere({ tabId: shown.tabId, adapter: { kind: a.kind, id: a.id }, ...destinations() });
    }

    async function addIt(a) {
      try {
        page.said('');
        await page.ask({ action: 'export-source-add', adapter: { kind: a.kind, id: a.id }, url: shown.url });
      } catch (error) {
        page.said(words().word(error));
        return;
      }
      await page.loadSources();
      await show(shown.tabId);
      status.textContent = words()('here_added', { name: a.name });
      // The focus stays on the adapter, its "Add" gone: on its "Export now".
      if (buttons.has(a.key)) buttons.get(a.key).focus();
    }

    // Its last run moves once an export ends.
    page.onEnded(() => (tabId === null ? undefined : show(tabId)));
    return { show, get shown() { return shown; }, chosen, destinations };
  }

  return { createHere };
});
