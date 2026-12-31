// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic WAW app's own script, as the operator's traces of 2026-12-31
// have it (paths and statuses only). As it loads it starts: GET
// /waw/api/webbnkg/init/global, then /waw/api/initialize, one after the
// other; after a card's page, then /waw/api/common/accountlist and the
// card's /waw/api/account/creditcard/details, and it POSTs its card summary
// (an XHR). EasyWeb opens the page's session only once that start has ended
// (the browser tests' stand-in holds the start until the run was refused
// once, as the real app's start comes a second or three after the page).
(function () {
  var card = sessionStorage.getItem('tdSyntheticRoute') === 'servlet/ca.tdbank.banking.servlet.AccountDetailsServlet';
  var calls = ['/waw/api/webbnkg/init/global', '/waw/api/initialize'];
  if (card) calls.push('/waw/api/common/accountlist', '/waw/api/account/creditcard/details?accountKey=tdk-c4');
  function next(i) {
    if (i === calls.length) {
      if (!card) return;
      var post = new XMLHttpRequest();
      post.open('POST', '/ms/clty/v1/summary/card');
      post.setRequestHeader('Content-Type', 'application/json');
      post.send('{}');
      return;
    }
    var xhr = new XMLHttpRequest();
    xhr.open('GET', calls[i]);
    xhr.onloadend = function () { next(i + 1); };
    xhr.send();
  }
  next(0);
})();
