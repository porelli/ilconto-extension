// Side panel — UI logic + messaging to background/content script
// SPDX-License-Identifier: AGPL-3.0-or-later
'use strict';

(function () {
  // ============================================================
  // DOM refs
  // ============================================================

  const els = {
    header: document.getElementById('be-header'),
    title: document.getElementById('be-title'),
    status: document.getElementById('be-status'),
    accountList: document.getElementById('be-account-list'),
    selectAll: document.getElementById('be-select-all'),
    fetchAccountsBtn: document.getElementById('be-fetch-accounts'),
    fetchTxnsBtn: document.getElementById('be-fetch-txns'),
    downloadCsvBtn: document.getElementById('be-download-csv'),
    progress: document.getElementById('be-progress'),
    progressText: document.getElementById('be-progress-text'),
    progressElapsed: document.getElementById('be-progress-elapsed'),
    log: document.getElementById('be-log'),
    copyLog: document.getElementById('be-copy-log'),
    clearLog: document.getElementById('be-clear-log'),
    hint: document.getElementById('be-hint'),
    timeframeCustom: document.getElementById('be-timeframe-custom'),
    rangeFrom: document.getElementById('be-range-from'),
    rangeTo: document.getElementById('be-range-to'),
    tabBanks: document.getElementById('be-tab-banks'),
    tabExport: document.getElementById('be-tab-export'),
    theme: document.getElementById('be-theme'),
    viewBanks: document.getElementById('be-view-banks'),
    viewExport: document.getElementById('be-view-export'),
    exportEmpty: document.getElementById('be-export-empty'),
    exportMain: document.getElementById('be-export-main'),
    gotoBanks: document.getElementById('be-goto-banks'),
    bankSearch: document.getElementById('be-bank-search'),
    bankGroups: document.getElementById('be-bank-groups'),
    saveLog: document.getElementById('be-save-log'),
    expandLog: document.getElementById('be-expand-log'),
  };

  // ============================================================
  // State
  // ============================================================

  let accounts = [];
  let records = [];
  let currentBankId = null;
  let fetchBankId = null; // bank ID captured at fetch start, stable across tab switches
  let fetchTabId = null;  // browser tab the fetch runs on (from the background relay)
  let exporting = 0;      // id of the running fetch + its automatic download (0: none)
  let exportSeq = 0;
  let pendingDetect = false; // a tab switch/load arrived while exporting
  // Export timeframe state (see timeframe.js / panel-storage.js)
  let stored = {};          // { [exportKey]: { date, at } } for the listed accounts
  let lastExport = null;    // context of the last fetch, for afterDownload()
  let busyTimer = null;
  let busyStart = 0;
  let view = 'banks';
  let userPickedView = false; // a tab click since the last bank detection
  let theme = 'system';

  // ============================================================
  // Helpers
  // ============================================================

  function log(msg) {
    const time = new Date().toLocaleTimeString();
    els.log.textContent += `[${time}] ${msg}\n`;
    els.log.scrollTop = els.log.scrollHeight;
  }

  function setBusy(active) {
    els.header.classList.toggle('busy', active);
    if (active) {
      busyStart = Date.now();
      busyTimer = setInterval(() => {
        const elapsed = Math.floor((Date.now() - busyStart) / 1000);
        const min = Math.floor(elapsed / 60);
        const sec = elapsed % 60;
        els.progressElapsed.textContent = min > 0
          ? `${min}m ${String(sec).padStart(2, '0')}s`
          : `${sec}s`;
      }, 1000);
      els.progressElapsed.textContent = '0s';
    } else {
      if (busyTimer) { clearInterval(busyTimer); busyTimer = null; }
      els.progressElapsed.textContent = '';
    }
  }

  function setProgress(msg) {
    els.progressText.textContent = msg;
    els.progress.classList.toggle('active', !!msg);
  }

  function setStatus(msg, type) {
    els.status.textContent = msg;
    els.status.className = 'be-status ' + type;
  }

  /**
   * What a failed fetch or download says: a step the browser aborted (the
   * page loaded again or closed under it, as pausing the site does) said
   * plainly, never in the error's own words; any other as its module said it.
   */
  function failedText(message) {
    if (!/abort/i.test(String(message)) && message !== 'Content script disconnected') return 'Error: ' + message;
    const pause = globalThis.IlContoPanelPause && globalThis.IlContoPanelPause.state;
    if (pause && pause.paused) return 'Stopped: you paused the extension on this site.';
    return 'The page was loaded again or closed before this was done. Try again.';
  }

  function clearStatus() {
    els.status.className = 'be-status';
    els.status.textContent = '';
  }

  function renderAccounts(accts, currentAccountId) {
    accounts = accts;
    els.accountList.innerHTML = '';
    for (const acct of accts) {
      // Accounts the bank can't serve from this page (e.g. a TD card before its
      // EasyWeb session exists) are shown but can't be selected.
      const checked = !acct.unavailable && (currentAccountId
        ? String(acct.id) === String(currentAccountId)
        : true);
      const li = document.createElement('li');
      li.className = 'be-account-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.disabled = !!acct.unavailable;
      cb.dataset.id = acct.id;
      const name = document.createElement('span');
      name.className = 'be-account-name';
      name.textContent = acct.name || acct.id;
      const type = document.createElement('span');
      type.className = 'be-account-type';
      type.textContent = acct.type;
      li.append(cb, name, type);
      if (acct.note) {
        const note = document.createElement('div');
        note.className = 'be-account-note';
        note.textContent = acct.note;
        li.appendChild(note);
        li.title = acct.note;
      }
      els.accountList.appendChild(li);
    }
    els.fetchTxnsBtn.disabled = accts.length === 0;
  }

  function getSelectedAccountIds() {
    const checkboxes = els.accountList.querySelectorAll('input[type="checkbox"]:checked');
    return Array.from(checkboxes).map(cb => cb.dataset.id);
  }

  // -- Export timeframe --

  function getChoice() {
    const el = document.querySelector('input[name="be-timeframe"]:checked');
    return el ? el.value : 'full';
  }

  function setChoice(choice) {
    const el = document.querySelector(`input[name="be-timeframe"][value="${choice}"]`);
    if (el) el.checked = true;
    els.timeframeCustom.hidden = choice !== 'custom';
  }

  document.querySelectorAll('input[name="be-timeframe"]').forEach((el) => {
    el.addEventListener('change', () => {
      const choice = getChoice();
      els.timeframeCustom.hidden = choice !== 'custom';
      if (currentBankId) PanelStorage.saveChoice(currentBankId, choice);
    });
  });

  // Load last-export dates for the listed accounts, show them, and pick the
  // default timeframe (saved choice, else "since" when any date exists).
  async function refreshStored() {
    if (!currentBankId || !accounts.length) return;
    stored = await PanelStorage.loadStored(currentBankId, accounts);
    for (const li of els.accountList.querySelectorAll('.be-account-item')) {
      const acct = accounts.find(a => String(a.id) === li.querySelector('input').dataset.id);
      if (!acct) continue;
      let line = li.querySelector('.be-account-last');
      if (!line) {
        line = document.createElement('div');
        line.className = 'be-account-last';
        li.appendChild(line);
      }
      const s = stored[acct.exportKey || acct.id];
      line.textContent = s ? `last download/check ${s.date}` : 'never downloaded/checked — full history';
    }
    const saved = await PanelStorage.loadChoice(currentBankId);
    setChoice(saved || (Object.keys(stored).length ? 'since' : 'full'));
  }

  function showNoBank() {
    els.accountList.innerHTML = '';
    els.fetchAccountsBtn.disabled = true;
    els.fetchTxnsBtn.disabled = true;
    els.downloadCsvBtn.disabled = true;
    els.title.textContent = 'Il Conto extension';
    els.exportEmpty.hidden = false;
    els.exportMain.hidden = true;
  }

  function hideNoBank() {
    els.exportEmpty.hidden = true;
    els.exportMain.hidden = false;
    els.fetchAccountsBtn.disabled = false;
  }

  // ============================================================
  // Views: Banks directory / Export
  // ============================================================

  function showView(name) {
    view = name;
    els.viewBanks.hidden = name !== 'banks';
    els.viewExport.hidden = name !== 'export';
    els.tabBanks.classList.toggle('on', name === 'banks');
    els.tabExport.classList.toggle('on', name === 'export');
    els.tabBanks.setAttribute('aria-selected', String(name === 'banks'));
    els.tabExport.setAttribute('aria-selected', String(name === 'export'));
    if (name === 'banks') renderDirectory();
  }

  els.tabBanks.addEventListener('click', () => { userPickedView = true; showView('banks'); });
  els.tabExport.addEventListener('click', () => { userPickedView = true; showView('export'); });
  els.gotoBanks.addEventListener('click', () => { userPickedView = true; showView('banks'); });

  async function renderDirectory() {
    const items = await PanelStorage.loadAll();
    const last = Banks.summarize(items);
    const today = new Date().toLocaleDateString('en-CA');
    const sections = Banks.sections(Banks.LIST, els.bankSearch.value);
    els.bankGroups.innerHTML = '';
    if (!sections.length) {
      const none = document.createElement('div');
      none.className = 'be-no-match';
      none.textContent = 'Nothing matches';
      els.bankGroups.appendChild(none);
      return;
    }
    for (const sec of sections) {
      const title = document.createElement('div');
      title.className = 'be-section';
      title.textContent = sec.title;
      els.bankGroups.appendChild(title);
      for (const g of sec.groups) {
        const head = document.createElement('div');
        head.className = 'be-country';
        const label = document.createElement('span');
        label.textContent = `${g.country.flag} ${g.country.name}`;
        const count = document.createElement('span');
        count.className = 'be-country-count';
        count.textContent = String(g.banks.length);
        head.append(label, count);
        els.bankGroups.appendChild(head);
        for (const b of g.banks) els.bankGroups.appendChild(bankCard(b, last[b.id], today));
      }
    }
  }

  function bankCard(b, lastDate, today) {
    const card = document.createElement('div');
    card.className = 'be-bank' + (b.id === currentBankId ? ' current' : '');
    const badge = document.createElement('div');
    badge.className = 'be-badge';
    badge.style.background = b.color;
    if (b.ink) badge.style.color = b.ink;
    badge.textContent = b.badge;
    const info = document.createElement('div');
    info.className = 'be-bank-info';
    const name = document.createElement('div');
    name.className = 'be-bank-name';
    name.textContent = b.name;
    if (b.id === currentBankId) name.appendChild(tag('Current'));
    const meta = document.createElement('div');
    meta.className = 'be-bank-meta';
    const m = Banks.meta(b, lastDate, today);
    meta.textContent = m.text;
    if (m.due) meta.classList.add('due');
    info.append(name, meta);
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'be-open';
    open.textContent = 'Open ↗';
    open.title = `Open ${b.name} in a new tab`;
    open.addEventListener('click', () => chrome.tabs.create({ url: b.url, active: true }));
    card.append(badge, info, open);
    return card;
  }

  function tag(text) {
    const t = document.createElement('span');
    t.className = 'be-tag';
    t.textContent = text;
    return t;
  }

  els.bankSearch.addEventListener('input', () => renderDirectory());

  // ============================================================
  // Theme: system → light → dark
  // ============================================================

  const THEME_ICON = { system: '◐', light: '☀', dark: '☾' };

  // theme.js already applied the cached choice before first paint; this
  // re-applies (and re-caches) whatever chrome.storage holds.
  function applyTheme(t) {
    theme = t;
    PanelTheme.apply(t);
    PanelTheme.writeCache(t);
    els.theme.textContent = THEME_ICON[t];
    els.theme.title = `Theme: ${t}`;
    els.theme.setAttribute('aria-label', `Theme: ${t}`);
  }

  els.theme.addEventListener('click', () => {
    const next = { system: 'light', light: 'dark', dark: 'system' }[theme];
    applyTheme(next);
    PanelStorage.saveTheme(next);
  });

  PanelTheme.onSystemChange(() => { if (theme === 'system') PanelTheme.apply('system'); });

  // ============================================================
  // Log: save / expand
  // ============================================================

  els.saveLog.addEventListener('click', () => {
    const blob = new Blob([els.log.textContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = Banks.logFilename(new Date());
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  });

  els.expandLog.addEventListener('click', () => {
    const on = !document.body.classList.contains('log-expanded');
    document.body.classList.toggle('log-expanded', on);
    els.expandLog.textContent = on ? 'Collapse' : 'Expand';
    els.log.scrollTop = els.log.scrollHeight;
  });

  // Copy log to clipboard
  els.copyLog.addEventListener('click', () => {
    navigator.clipboard.writeText(els.log.textContent).then(() => {
      els.copyLog.textContent = 'Copied!';
      els.copyLog.classList.add('copied');
      setTimeout(() => {
        els.copyLog.textContent = 'Copy';
        els.copyLog.classList.remove('copied');
      }, 2000);
    });
  });

  // Clear log
  els.clearLog.addEventListener('click', () => {
    els.log.innerHTML = '';
  });

  // ============================================================
  // Send message to content script via background relay
  // ============================================================

  function sendToContent(message) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { ...message, target: 'background' },
        (response) => {
          if (chrome.runtime.lastError) {
            resolve({ error: chrome.runtime.lastError.message });
          } else {
            resolve(response || {});
          }
        }
      );
    });
  }

  // ============================================================
  // Bank detection
  // ============================================================

  async function detectBank() {
    await detectBankInner();
    // Banks when there's nothing to export, Export when there is — unless the
    // user picked a tab since the last detection.
    if (!userPickedView) showView(currentBankId ? 'export' : 'banks');
    else if (view === 'banks') renderDirectory();
    userPickedView = false;
  }

  async function detectBankInner() {
    const resp = await sendToContent({ action: 'detect-bank' });
    if (resp.error) {
      currentBankId = null;
      showNoBank();
      els.hint.className = 'be-hint';
      return;
    }
    if (resp.bank) {
      currentBankId = resp.bank;
      els.title.textContent = resp.name;
      hideNoBank();
      if (resp.hint) {
        els.hint.textContent = resp.hint;
        els.hint.className = 'be-hint active';
      } else {
        els.hint.className = 'be-hint';
      }
      log(`Detected bank: ${resp.bank} (${resp.name})`);
    } else {
      currentBankId = null;
      showNoBank();
      els.hint.className = 'be-hint';
    }
  }

  // ============================================================
  // Event handlers
  // ============================================================

  // Select all toggle
  els.selectAll.addEventListener('click', () => {
    const checkboxes = els.accountList.querySelectorAll('input[type="checkbox"]:not(:disabled)');
    const allChecked = Array.from(checkboxes).every(cb => cb.checked);
    checkboxes.forEach(cb => { cb.checked = !allChecked; });
  });

  // Fetch Accounts
  els.fetchAccountsBtn.addEventListener('click', async () => {
    els.fetchAccountsBtn.disabled = true;
    clearStatus();
    setBusy(true);
    setProgress('Fetching accounts...');

    const resp = await sendToContent({ action: 'fetch-accounts' });

    if (resp.error) {
      setStatus(failedText(resp.error), 'error');
      log(failedText(resp.error));
    } else {
      const accts = resp.accounts || [];
      renderAccounts(accts, resp.currentAccountId);
      await refreshStored();
      setStatus(`Found ${accts.length} account(s)`, 'success');
      log(`Found ${accts.length} accounts`);
    }

    els.fetchAccountsBtn.disabled = false;
    setBusy(false);
    setProgress('');
  });

  // Fetch Transactions (port-based streaming)
  els.fetchTxnsBtn.addEventListener('click', () => {
    const selectedIds = getSelectedAccountIds();
    if (selectedIds.length === 0) {
      setStatus('No accounts selected', 'error');
      return;
    }

    const choice = getChoice();
    if (choice === 'custom' && els.rangeFrom.value && els.rangeTo.value && els.rangeFrom.value > els.rangeTo.value) {
      setStatus('Custom range: "From" is after "To"', 'error');
      return;
    }
    const today = new Date().toLocaleDateString('en-CA');
    if (choice === 'custom' && els.rangeTo.value && els.rangeTo.value > today) {
      setStatus('Custom range: "To" can\'t be in the future', 'error');
      return;
    }
    const selectedAccounts = accounts.filter(a => selectedIds.includes(String(a.id)));
    const ranges = Timeframe.computeRanges(selectedAccounts, choice, stored, today,
      { from: els.rangeFrom.value || null, to: els.rangeTo.value || null });
    lastExport = { bankId: currentBankId, accounts: selectedAccounts, choice, ranges, status: {}, stored: { ...stored }, today };
    for (const a of selectedAccounts) {
      const r = ranges[a.id];
      log(`${a.name || a.id}: ${r.from || r.to ? `${r.from || 'start'} → ${r.to || 'today'}` : 'full history'}`);
    }

    fetchBankId = currentBankId;
    fetchTabId = null;
    const exportId = exporting = ++exportSeq;
    els.fetchTxnsBtn.disabled = true;
    els.downloadCsvBtn.disabled = true;
    clearStatus();
    setBusy(true);
    setProgress('Fetching transactions...');

    const port = chrome.runtime.connect({ name: 'fetch-transactions' });

    port.onMessage.addListener((msg) => {
      switch (msg.type) {
        case 'tab':
          fetchTabId = msg.tabId;
          break;
        case 'progress':
          setProgress(msg.message);
          break;
        case 'log':
          log(msg.message);
          break;
        case 'done':
          records = msg.records || [];
          if (lastExport) {
            lastExport.status = msg.status || {};
            for (const a of lastExport.accounts) {
              const st = lastExport.status[a.id];
              if (st !== 'complete') log(`${a.name || a.id}: ${st || 'no status'} — last download/check date not updated`);
            }
          }
          setStatus(`Fetched ${records.length} transaction(s)`, 'success');
          log(`Total: ${records.length} transaction records`);
          els.downloadCsvBtn.disabled = records.length === 0;
          els.fetchTxnsBtn.disabled = false;
          setBusy(false);
          setProgress('');
          port.disconnect();
          // Auto-download CSV
          if (records.length > 0) {
            downloadCsv().finally(() => endExport(exportId));
          } else if (lastExport) {
            // Nothing new: remember the check for the complete accounts
            PanelStorage.afterCheck(lastExport).then(async (updates) => {
              const n = Object.keys(updates).length;
              log(n ? `No new transactions — saved last download/check date for ${n} account(s)` : 'No new transactions');
              if (n) { await refreshStored(); renderDirectory(); }
            }).finally(() => endExport(exportId));
          } else {
            endExport(exportId);
          }
          break;
        case 'error':
          setStatus(failedText(msg.message), 'error');
          log(failedText(msg.message));
          els.fetchTxnsBtn.disabled = false;
          setBusy(false);
          setProgress('');
          port.disconnect();
          endExport(exportId);
          break;
      }
    });

    port.onDisconnect.addListener(() => {
      // Ensure UI is cleaned up if port disconnects unexpectedly
      if (els.fetchTxnsBtn.disabled) {
        els.fetchTxnsBtn.disabled = false;
        setBusy(false);
        setProgress('');
        endExport(exportId);
      }
    });

    // Send start message with account IDs and full account objects
    port.postMessage({
      action: 'start',
      accountIds: selectedIds,
      accounts: accounts,
      ranges: ranges,
    });
  });

  // Download CSV — send to the content script of the tab the fetch ran on
  // (records are cleared whenever the panel re-detects, so they always
  // belong to that tab), which has document access.
  els.downloadCsvBtn.addEventListener('click', () => downloadCsv());

  async function downloadCsv() {
    if (records.length === 0) {
      setStatus('No transactions to download', 'error');
      return;
    }

    const resp = await sendToContent({
      action: 'download-csv',
      tabId: fetchTabId == null ? undefined : fetchTabId,
      records: records,
      bankId: fetchBankId || currentBankId,
      filenameSuffix: lastExport ? Timeframe.filenameSuffix(lastExport.ranges, lastExport.today) : undefined,
    });

    // Remember the export (complete accounts only; never on a failed download)
    if (lastExport) {
      const updates = await PanelStorage.afterDownload(resp, lastExport);
      if (Object.keys(updates).length) {
        log(`Saved last download/check date for ${Object.keys(updates).length} account(s)`);
        await refreshStored();
        renderDirectory();
      }
    }

    if (resp.error) {
      setStatus(failedText(resp.error), 'error');
      log('Downloading the CSV: ' + failedText(resp.error));
    } else {
      setStatus(`Downloaded ${resp.filename}`, 'success');
      log(`Downloaded ${resp.filename} (${records.length} records)`);
    }
  }

  // ============================================================
  // Tab change detection — re-detect bank
  // ============================================================

  // Reset state and re-detect — but never mid-export: that would hide the
  // export's status/progress. The export finishes on its own tab, then
  // endExport() catches up.
  function onTabChange() {
    if (exporting) { pendingDetect = true; return; }
    accounts = [];
    records = [];
    els.accountList.innerHTML = '';
    els.fetchTxnsBtn.disabled = true;
    els.downloadCsvBtn.disabled = true;
    clearStatus();
    detectBank();
  }

  function endExport(id) {
    if (exporting !== id) return; // already ended, or a newer export is running
    exporting = 0;
    if (pendingDetect) { pendingDetect = false; onTabChange(); }
  }

  chrome.tabs.onActivated.addListener(onTabChange);

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete') {
      // Re-detect when the active tab finishes loading
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0] && tabs[0].id === tabId) onTabChange();
      });
    }
  });

  // ============================================================
  // Init
  // ============================================================

  log('Il Conto extension v1.0.0 loaded');
  applyTheme(PanelTheme.readCache());
  PanelStorage.loadTheme().then(applyTheme);
  showView('banks');
  detectBank();
  // The pause, as in the toolbar popup, on the active tab as it changes.
  globalThis.IlContoPanelPause = IlContoPauseUi.mount(globalThis, { follow: true }).ui;
  // The active tab's domains while you browse a supported site, live (ADR-1021).
  globalThis.IlContoPanelBrowsing = IlContoActivityUi.mountTab(globalThis, { follow: true }).ui;
  // Network, under the log: the domains of the run of the active tab's
  // site's adapter, live while it goes on, else its last one (ADR-1002,
  // decision 17), following the window's active tab (never the panel's own,
  // when it is opened in a tab).
  const ext = globalThis.browser || chrome;
  const network = IlContoActivityUi.createNetworkUi(document, document.getElementById('be-network-host'), ext, {
    prefix: 'be-network',
    empty: 'No adapter for this site has run in this browser yet.',
  });
  globalThis.IlContoPanelNetwork = network;
  let networkHost = null;
  const NO_SITE = 'Open a bank in this window: the domains of its last run show here.';
  function showNetworkFor(url) {
    let host = null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') host = parsed.hostname;
    } catch { /* not a page's address */ }
    networkHost = host;
    network.select((kept) => IlContoActivityUi.runFor(kept, networkHost), host === null ? NO_SITE : 'No adapter for this site has run in this browser yet.');
  }
  (async () => {
    const own = ext.tabs.getCurrent ? await ext.tabs.getCurrent() : undefined;
    const windowId = ext.windows ? (await ext.windows.getCurrent()).id : null;
    let followed = null;
    const follow = async (tabId) => {
      followed = tabId;
      const tab = await ext.tabs.get(tabId).catch(() => null);
      if (tab && followed === tabId) showNetworkFor(tab.url || '');
    };
    ext.tabs.onActivated.addListener((info) => {
      if ((windowId === null || info.windowId === windowId) && (!own || info.tabId !== own.id)) follow(info.tabId);
    });
    ext.tabs.onUpdated.addListener((tabId, info) => {
      if (tabId === followed && typeof info.url === 'string') showNetworkFor(info.url);
    });
    const [active] = await ext.tabs.query({ active: true, currentWindow: true });
    if (active && (!own || active.id !== own.id)) await follow(active.id);
    else showNetworkFor('');
    await network.refresh();
  })().catch(() => null);
})();
