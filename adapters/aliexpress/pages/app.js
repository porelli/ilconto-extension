// Synthetic: the orders page's app client, lib.mtop, as far as the adapter uses it: it asks
// acs.aliexpress.com for an API (GET with its data in the query, POST with it in a form) and
// answers the API's answer, or rejects with it when its ret isn't SUCCESS. It needs the site's
// security SDK: without it, the app never boots (no lib.mtop).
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
  window.lib = { mtop: { request: request } };
})();
