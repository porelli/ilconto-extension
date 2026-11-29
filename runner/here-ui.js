// Il Conto extension: "On this site", at the top of the side panel (ADR-1002
// decision 28; the user's request of 2026-11-29: "if I'm on the website I
// cannot run an export using the side panel").
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// For the window's active tab: each bundled or installed adapter that serves
// its site, by name, whether it is one of the person's sources, and its last
// run (its source's, else its last run's in this browser, in the shared
// pages' words), with "Export now" (to Il Conto and/or files, chosen here
// with the shared pages' words: it runs on that tab as it is, never
// navigating it, and is followed in the panel's progress and Network as any
// export is; the site needn't be a source) and, when it isn't a source yet,
// "Add as a source" (its page this tab's, so "Update all" exports it next
// time). Off a supported site it says so. Its own words in English and
// French, the shared pages' language.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoHereUi = api;
})(globalThis, () => {
  'use strict';

  /** What the block says, in the shared pages' languages. */
  const WORDS = {
    en: {
      title: 'Export this site',
      none: "The extension has no adapter for this page's site. Open a bank, broker or store it supports in this window to export it from here.",
      source: 'One of your sources',
      notSource: 'Not one of your sources yet',
      exportNow: 'Export now',
      exportLabel: (name) => `Export now: ${name}`,
      add: 'Add as a source',
      addLabel: (name) => `Add as a source: ${name}`,
      added: (name) => `${name} is one of your sources now: Update all exports it next time.`,
      started: (name) => `Exporting ${name} from this tab.`,
      connectFirst: 'Off until the extension is connected: connect it under "Your Il Conto".',
    },
    fr: {
      title: 'Exporter ce site',
      none: 'L’extension n’a pas d’adaptateur pour le site de cette page. Ouvrez dans cette fenêtre une banque, un courtier ou un magasin qu’elle prend en charge pour l’exporter d’ici.',
      source: 'Une de vos sources',
      notSource: 'Pas encore une de vos sources',
      exportNow: 'Exporter maintenant',
      exportLabel: (name) => `Exporter maintenant : ${name}`,
      add: 'Ajouter comme source',
      addLabel: (name) => `Ajouter comme source : ${name}`,
      added: (name) => `${name} fait maintenant partie de vos sources : la prochaine mise à jour de toutes l’exportera.`,
      started: (name) => `Export de ${name} depuis cet onglet.`,
      connectFirst: 'Indisponible tant que l’extension n’est pas connectée : connectez-la sous « Your Il Conto ».',
    },
  };

  /**
   * The block in `host` of `doc`, over the extension's `api` and `env`:
   * { page (runner/export-page.js's), pages (the shared pages), pagesUi
   * (runner/source-pages-ui.js), timeZone() }. `show(tabId)` draws it for
   * that tab (null: none), answering what it drew.
   */
  function createHere(doc, host, env) {
    const { page, pages, pagesUi } = env;
    const language = () => pagesUi.languageOf();
    const words = () => WORDS[language()] || WORDS.en;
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
    // The choice, kept as the person leaves it while the block is drawn again.
    const chosen = { ilconto: false, files: true };
    let shown = null;
    let tabId = null;
    /** Each adapter's "Export now" as last drawn, by its source key. */
    let buttons = new Map();

    /** One destination's box (`box`) and its row (`node`), in the shared words. */
    function choice(name) {
      const id = `be-here-to-${name}`;
      const box = el('input', { type: 'checkbox', id, 'aria-describedby': `${id}-hint` });
      box.checked = chosen[name];
      box.addEventListener('change', () => {
        chosen[name] = box.checked;
      });
      const hint = el('p', { class: 'be-note', id: `${id}-hint`, text: pages.say(language(), `outputsChoice.${name}Hint`) });
      const node = el('div', { class: 'be-output' }, box,
        el('label', { for: id, id: `${id}-label`, text: pages.say(language(), `outputsChoice.${name}`) }),
        hint);
      return { box, node, hint };
    }

    function draw(state) {
      const w = words();
      const head = el('div', { class: 'be-section-title' }, el('span', { id: 'be-here-title', text: w.title }));
      const section = el('section', { class: 'be-panel be-section', id: 'be-here', 'aria-labelledby': 'be-here-title', lang: language() }, head);
      if (state.adapters.length === 0) {
        section.appendChild(el('p', { class: 'be-note', id: 'be-here-none', text: w.none }));
      } else {
        const list = el('ul', { class: 'be-adapter-list', id: 'be-here-list', 'aria-labelledby': 'be-here-title' });
        buttons = new Map();
        for (const a of state.adapters) {
          const last = pages.lastRun(language(), a.last_run, env.timeZone()).text;
          const exportNow = el('button', { class: 'be-action-btn primary', type: 'button', 'aria-label': w.exportLabel(a.name), text: w.exportNow });
          exportNow.addEventListener('click', () => exportIt(a));
          buttons.set(a.key, exportNow);
          const item = el('li', { class: 'be-adapter-item', 'data-key': a.key },
            el('p', { class: 'be-adapter-name', text: a.name }),
            el('p', { class: 'be-note', text: a.source ? w.source : w.notSource }),
            el('p', { class: 'be-note', text: last }),
            exportNow);
          if (!a.source) {
            const add = el('button', { class: 'be-action-btn secondary', type: 'button', 'aria-label': w.addLabel(a.name), text: w.add });
            add.addEventListener('click', () => addIt(a));
            item.appendChild(add);
          }
          list.appendChild(item);
        }
        const [ilconto, files] = [choice('ilconto'), choice('files')];
        ilconto.box.disabled = !page.connected;
        if (!page.connected) {
          ilconto.box.checked = false;
          chosen.ilconto = false;
          // Off: says why, and where it is turned on.
          ilconto.hint.textContent = w.connectFirst;
        }
        section.appendChild(list);
        section.appendChild(el('fieldset', { class: 'be-outputs', 'aria-labelledby': 'be-here-title' }, ilconto.node, files.node));
      }
      section.appendChild(status);
      host.replaceChildren(section);
      return section;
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
      status.textContent = words().started(a.name);
      await page.exportHere({ tabId: shown.tabId, adapter: { kind: a.kind, id: a.id }, ilconto: chosen.ilconto, files: chosen.files });
    }

    async function addIt(a) {
      try {
        page.said('');
        await page.ask({ action: 'export-source-add', adapter: { kind: a.kind, id: a.id }, url: shown.url });
      } catch (error) {
        page.said(error.message);
        return;
      }
      await page.loadSources();
      await show(shown.tabId);
      status.textContent = words().added(a.name);
      // The focus stays on the adapter, its "Add" gone: on its "Export now".
      if (buttons.has(a.key)) buttons.get(a.key).focus();
    }

    // Its last run moves once an export ends.
    page.onEnded(() => (tabId === null ? undefined : show(tabId)));
    return { show, get shown() { return shown; }, chosen };
  }

  return { WORDS, createHere };
});
