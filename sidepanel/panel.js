// Side panel — UI logic + messaging to background/content script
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
  };

  // ============================================================
  // State
  // ============================================================

  let accounts = [];
  let records = [];
  let currentBankId = null;
  let fetchBankId = null; // bank ID captured at fetch start, stable across tab switches
  // Export timeframe state (see timeframe.js / panel-storage.js)
  let stored = {};          // { [exportKey]: { date, at } } for the listed accounts
  let lastExport = null;    // context of the last fetch, for afterDownload()
  let busyTimer = null;
  let busyStart = 0;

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
        note.style.cssText = 'font-size: 11px; opacity: 0.75; margin-left: 22px;';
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
      line.textContent = s ? `last export ${s.date}` : 'never exported — full history';
    }
    const saved = await PanelStorage.loadChoice(currentBankId);
    setChoice(saved || (Object.keys(stored).length ? 'since' : 'full'));
  }

  function showNoBank() {
    els.accountList.innerHTML = '';
    els.fetchAccountsBtn.disabled = true;
    els.fetchTxnsBtn.disabled = true;
    els.downloadCsvBtn.disabled = true;
    els.title.textContent = 'Bank Extract v1.0.0';

    const body = document.querySelector('.be-body');
    // Remove existing no-bank message if present
    const existing = body.querySelector('.be-no-bank');
    if (existing) existing.remove();

    const div = document.createElement('div');
    div.className = 'be-no-bank';
    div.innerHTML = `
      <p>No supported bank detected on the active tab.</p>
      <p>Navigate to a supported bank website and this panel will update automatically.</p>
      <div class="be-supported">
        Supported banks:<br>
        Wealthsimple &middot; TD &middot; TD WebBroker &middot; BMO &middot; Tangerine &middot; CTFS &middot; ubank &middot; CommBank
      </div>
    `;
    body.insertBefore(div, body.firstChild);
  }

  function hideNoBank() {
    const existing = document.querySelector('.be-no-bank');
    if (existing) existing.remove();
    els.fetchAccountsBtn.disabled = false;
  }

  // Copy log to clipboard
  els.copyLog.addEventListener('click', () => {
    navigator.clipboard.writeText(els.log.textContent).then(() => {
      els.copyLog.textContent = '(copied!)';
      els.copyLog.classList.add('copied');
      setTimeout(() => {
        els.copyLog.textContent = '(copy)';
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
    const resp = await sendToContent({ action: 'detect-bank' });
    if (resp.error) {
      currentBankId = null;
      showNoBank();
      els.hint.className = 'be-hint';
      return;
    }
    if (resp.bank) {
      currentBankId = resp.bank;
      els.title.textContent = `Bank Extract v1.0.0 - ${resp.name}`;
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
      setStatus('Error: ' + resp.error, 'error');
      log('ERROR: ' + resp.error);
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
    els.fetchTxnsBtn.disabled = true;
    els.downloadCsvBtn.disabled = true;
    clearStatus();
    setBusy(true);
    setProgress('Fetching transactions...');

    const port = chrome.runtime.connect({ name: 'fetch-transactions' });

    port.onMessage.addListener((msg) => {
      switch (msg.type) {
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
              if (st !== 'complete') log(`${a.name || a.id}: ${st || 'no status'} — last export date not updated`);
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
            els.downloadCsvBtn.click();
          }
          break;
        case 'error':
          setStatus('Error: ' + msg.message, 'error');
          log('ERROR: ' + msg.message);
          els.fetchTxnsBtn.disabled = false;
          setBusy(false);
          setProgress('');
          port.disconnect();
          break;
      }
    });

    port.onDisconnect.addListener(() => {
      // Ensure UI is cleaned up if port disconnects unexpectedly
      if (els.fetchTxnsBtn.disabled) {
        els.fetchTxnsBtn.disabled = false;
        setBusy(false);
        setProgress('');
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

  // Download CSV — send to content script which has document access
  els.downloadCsvBtn.addEventListener('click', async () => {
    if (records.length === 0) {
      setStatus('No transactions to download', 'error');
      return;
    }

    const resp = await sendToContent({
      action: 'download-csv',
      records: records,
      bankId: fetchBankId || currentBankId,
      filenameSuffix: lastExport ? Timeframe.filenameSuffix(lastExport.ranges, lastExport.today) : undefined,
    });

    // Remember the export (complete accounts only; never on a failed download)
    if (lastExport) {
      const updates = await PanelStorage.afterDownload(resp, lastExport);
      if (Object.keys(updates).length) {
        log(`Saved last-export date for ${Object.keys(updates).length} account(s)`);
        await refreshStored();
      }
    }

    if (resp.error) {
      setStatus('Error: ' + resp.error, 'error');
      log('ERROR downloading CSV: ' + resp.error);
    } else {
      setStatus(`Downloaded ${resp.filename}`, 'success');
      log(`Downloaded ${resp.filename} (${records.length} records)`);
    }
  });

  // ============================================================
  // Tab change detection — re-detect bank
  // ============================================================

  chrome.tabs.onActivated.addListener(() => {
    // Reset state on tab switch
    accounts = [];
    records = [];
    els.accountList.innerHTML = '';
    els.fetchTxnsBtn.disabled = true;
    els.downloadCsvBtn.disabled = true;
    clearStatus();
    detectBank();
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete') {
      // Re-detect when the active tab finishes loading
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0] && tabs[0].id === tabId) {
          accounts = [];
          records = [];
          els.accountList.innerHTML = '';
          els.fetchTxnsBtn.disabled = true;
          els.downloadCsvBtn.disabled = true;
          clearStatus();
          detectBank();
        }
      });
    }
  });

  // ============================================================
  // Init
  // ============================================================

  log('Bank Extract v1.0.0 loaded');
  detectBank();
})();
