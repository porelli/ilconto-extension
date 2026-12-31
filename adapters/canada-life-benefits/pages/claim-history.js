// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic Canada Life claim history's own script
// (/identity/s/benefits/claim-history): as the page loads, its components
// ask the claims site's Aura endpoint (/identity/s/sfsites/aura) for their
// data, each request carrying the app's aura.context, page URI and
// aura.token, as the operator's trace of 2026-12-31 has it
// (MclawClaimHistoryController.getUserFlag, getPoliciesDetails,
// getProcesseedClaimList). It sends them in turn, a quarter second apart,
// again and again, so a run's page code sees one whenever it starts, as the
// real page sends its calls for some time as it loads. All are actions the
// adapter's manifest names (ADR-1009), so the guard lets them through in
// Firefox too.
(function () {
  var context = JSON.stringify({ mode: 'PROD', fwuid: 'clb.SYNTHETIC-fwuid-9a20c7', app: 'siteforce:communityApp', loaded: {} });
  var calls = [
    ['getUserFlag', {}],
    ['getPoliciesDetails', {}],
    ['getProcesseedClaimList', { policyId: 'a1BSYNTH0000001', offset: 0 }],
  ];
  var n = 0;
  var send = function () {
    var call = calls[n % calls.length];
    n += 1;
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/identity/s/sfsites/aura?r=' + n + '&aura.ApexAction.execute=1');
    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8');
    var action = { id: n + ';a', descriptor: 'aura://ApexActionController/ACTION$execute', callingDescriptor: 'UNKNOWN', params: { namespace: '', classname: 'MclawClaimHistoryController', method: call[0], params: call[1], cacheable: false, isContinuation: false } };
    xhr.send(new URLSearchParams({ message: JSON.stringify({ actions: [action] }), 'aura.context': context, 'aura.pageURI': '/identity/s/benefits/claim-history', 'aura.token': 'clb.SYNTHETIC-aura-token-7d1f30' }).toString());
  };
  send();
  setInterval(send, 250);
})();
