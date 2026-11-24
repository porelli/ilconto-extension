// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic Canada Life page's own script: it polls the Aura endpoint
// every quarter second, its requests carrying the app's aura.context and
// aura.token, as the site's app does every few seconds.
(function () {
  var context = JSON.stringify({ mode: 'PROD', fwuid: 'cl.SYNTHETIC-fwuid-71c4e0', app: 'siteforce:communityApp', loaded: {} });
  var poll = function () {
    var xhr = new XMLHttpRequest();
    xhr.open('POST', '/s/sfsites/aura?r=1&ui-comm-runtime-components-aura-components-siteforce-qb.Quarterback.validateRoute=1');
    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8');
    xhr.send(new URLSearchParams({ message: '{"actions":[]}', 'aura.context': context, 'aura.pageURI': '/s/', 'aura.token': 'cl.SYNTHETIC-aura-token-4b8e92' }).toString());
  };
  setInterval(poll, 250);
})();
