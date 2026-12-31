// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic Canada Life portfolio's own script: as the page loads, its
// components ask for their data, each an Aura request carrying the app's
// aura.context and aura.token, as the operator's trace of 2026-12-31 has it
// (MclawGetSavingsPortfolioController.getSavingsPortfolio,
// MclawSavingsController.getMember). It sends them in turn, a quarter second
// apart, again and again, so a run's page code sees one whenever it starts,
// as the real page sends its calls for some time as it loads. Both are
// actions the adapter's manifest names (ADR-1009), so the guard lets them
// through in Firefox too.
(function () {
  var context = JSON.stringify({ mode: 'PROD', fwuid: 'cl.SYNTHETIC-fwuid-71c4e0', app: 'siteforce:communityApp', loaded: {} });
  var calls = [
    ['MclawGetSavingsPortfolioController', 'getSavingsPortfolio', { language: 'en' }],
    ['MclawSavingsController', 'getMember', {}],
  ];
  var n = 0;
  var send = function () {
    var call = calls[n % calls.length];
    n += 1;
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/s/sfsites/aura?r=' + n + '&aura.ApexAction.execute=1');
    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8');
    var action = { id: n + ';a', descriptor: 'aura://ApexActionController/ACTION$execute', callingDescriptor: 'UNKNOWN', params: { namespace: '', classname: call[0], method: call[1], params: call[2], cacheable: false, isContinuation: false } };
    xhr.send(new URLSearchParams({ message: JSON.stringify({ actions: [action] }), 'aura.context': context, 'aura.pageURI': '/s/savings/your-portfolio', 'aura.token': 'cl.SYNTHETIC-aura-token-4b8e92' }).toString());
  };
  send();
  setInterval(send, 250);
})();
