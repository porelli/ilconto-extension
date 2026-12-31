// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic EasyWeb older pages' own script, as the operator's trace of
// 2026-12-31 has them (paths and statuses only): each page moves the tab on
// by itself as it loads. NorthStar's entry keeps its route and goes to
// blank.jsp; blank.jsp goes to the route's page (a card's details or
// Statements & Documents); that page posts its form to /waw/api/ssologin,
// which answers 301 to the WAW app (/waw/webui/acct/).
(function () {
  var path = location.pathname;
  if (path === '/waw/ezw/servlet/TransferInFromNorthStarServlet') {
    sessionStorage.setItem('tdSyntheticRoute', new URLSearchParams(location.search).get('ezwTargetRoute') || '');
    location.replace('/waw/ezw/blank.jsp');
  } else if (path === '/waw/ezw/blank.jsp') {
    location.replace('/waw/ezw/' + sessionStorage.getItem('tdSyntheticRoute'));
  } else {
    document.forms[0].submit();
  }
})();
