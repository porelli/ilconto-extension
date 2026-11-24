// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic ING page's own script: the session token on <ing-globals>
// and a key store that signs messages, as ING's web app keeps them in the
// page's memory. Its "signature" is a checksum, nothing of RSA.
(function () {
  var globals = document.createElement('ing-globals');
  globals.client = { token: 'ing.SYNTHETIC-token-2b7e41f09c3d' };
  document.documentElement.appendChild(globals);
  var store = document.createElement('ing-key-store');
  store.signMessage = function (message) {
    var sum = 7;
    for (var i = 0; i < message.length; i += 1) sum = (sum * 31 + message.charCodeAt(i)) % 4294967291;
    return 'ing.SYNTHETIC-signature-' + sum.toString(16);
  };
  document.documentElement.appendChild(store);
})();
