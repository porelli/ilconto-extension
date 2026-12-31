// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic WAW app's own script: as it loads after a card's page it
// POSTs its card summary (an XHR), as EasyWeb's app does; after Statements &
// Documents it sends nothing (the operator's trace of 2026-12-31).
(function () {
  if (sessionStorage.getItem('tdSyntheticRoute') !== 'servlet/ca.tdbank.banking.servlet.AccountDetailsServlet') return;
  var xhr = new XMLHttpRequest();
  xhr.open('POST', '/ms/clty/v1/summary/card');
  xhr.setRequestHeader('Content-Type', 'application/json');
  xhr.send('{}');
})();
