// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic Canada Life page's own script: it polls the Aura endpoint
// every quarter second, its requests carrying the app's aura.context and
// aura.token, as the site's app does every few seconds: its route check, an
// action the adapter's manifest names (ADR-1009), so the guard lets it
// through in Firefox too.
(function () {
  var context = JSON.stringify({ mode: 'PROD', fwuid: 'cl.SYNTHETIC-fwuid-71c4e0', app: 'siteforce:communityApp', loaded: {} });
  var poll = function () {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/s/sfsites/aura?r=1&ui-comm-runtime-components-aura-components-siteforce-qb.Quarterback.validateRoute=1');
    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8');
    var check = { id: '1;a', descriptor: 'serviceComponent://ui.comm.runtime.components.aura.components.siteforce.qb.QuarterbackController/ACTION$validateRoute', callingDescriptor: 'UNKNOWN', params: { routeId: '', path: '/s/' } };
    xhr.send(new URLSearchParams({ message: JSON.stringify({ actions: [check] }), 'aura.context': context, 'aura.pageURI': '/s/', 'aura.token': 'cl.SYNTHETIC-aura-token-4b8e92' }).toString());
  };
  setInterval(poll, 250);
})();
