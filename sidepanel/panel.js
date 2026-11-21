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
  };

  // ============================================================
  // State
  // ============================================================

  let accounts = [];
  let records = [];
  let currentBankId = null;
  let fetchBankId = null; // bank ID captured at fetch start, stable across tab switches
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
        Wealthsimple &middot; TD &middot; TD WebBroker &middot; BMO &middot; Tangerine &middot; CTFS &middot; ubank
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
    });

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
