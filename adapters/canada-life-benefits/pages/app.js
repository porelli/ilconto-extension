// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic Canada Life benefits page's own script: it polls its Aura
// endpoint (/identity/s/sfsites/aura, the claims site's own) every quarter
// second, its requests carrying the app's aura.context, page URI and
// aura.token, as the site's app does as the person moves about: its route
// check, an action the adapter's manifest names (ADR-1009), so the guard
// lets it through in Firefox too.
(function () {
  var context = JSON.stringify({ mode: 'PROD', fwuid: 'clb.SYNTHETIC-fwuid-9a20c7', app: 'siteforce:communityApp', loaded: {} });
  var poll = function () {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/identity/s/sfsites/aura?r=1&ui-comm-runtime-components-aura-components-siteforce-qb.Quarterback.validateRoute=1');
    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8');
    var check = { id: '1;a', descriptor: 'serviceComponent://ui.comm.runtime.components.aura.components.siteforce.qb.QuarterbackController/ACTION$validateRoute', callingDescriptor: 'UNKNOWN', params: { routeId: '', path: '/identity/s/' } };
    xhr.send(new URLSearchParams({ message: JSON.stringify({ actions: [check] }), 'aura.context': context, 'aura.pageURI': '/identity/s/benefits/claim-history', 'aura.token': 'clb.SYNTHETIC-aura-token-7d1f30' }).toString());
  };
  setInterval(poll, 250);
})();
