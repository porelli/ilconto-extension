// Synthetic: the orders page's app client, lib.mtop, as pages/app.js has it, but defined as
// AliExpress's app may define it: once the page has loaded, a second after its load event (its
// app booting). A run that asks before then finds no client.
// SPDX-License-Identifier: AGPL-3.0-or-later
(function () {
  if (!window.lzdSec || !window.lzdSec.ready) return;
  function request(opts) {
    var post = /^post$/i.test(opts.type || opts.method || '');
    var data = JSON.stringify(opts.data || {});
    var query = new URLSearchParams({ jsv: '2.7.2', appKey: 'SYNTHETIC', api: opts.api, v: opts.v, type: 'originaljson', dataType: 'json' });
    if (!post) query.set('data', data);
    var url = 'https://acs.aliexpress.com/h5/' + opts.api + '/' + opts.v + '/?' + query.toString();
    var init = post
      ? { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ data: data }).toString() }
      : { credentials: 'include' };
    return fetch(url, init).then(function (r) { return r.json(); }).then(function (res) {
      return /^SUCCESS/.test((res.ret || [])[0] || '') ? res : Promise.reject(res);
    });
  }
  window.addEventListener('load', function () {
    setTimeout(function () {
      window.lib = { mtop: { request: request } };
    }, 1000);
  });
})();
