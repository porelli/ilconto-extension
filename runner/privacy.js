// Il Conto extension: what the network layer never sees, off during a run
// (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// declarativeNetRequest and webRequest see requests, not WebRTC (STUN, TURN,
// data channels) or the connections and DNS lookups the browser makes ahead
// for `<link rel=preconnect|dns-prefetch>`. So while a run goes on:
// - WebRTC: Chrome's `webRTCIPHandlingPolicy` is `disable_non_proxied_udp`
//   (no UDP that doesn't go through a proxy: no STUN, no direct peers);
//   Firefox's `peerConnectionEnabled` is off (no RTCPeerConnection at all);
// - `networkPredictionEnabled` is off in both (no preconnects, no DNS
//   prefetching).
// Each is cleared after the run, which gives back whatever was set before
// (the person's choice, or another extension's). A setting another
// extension holds can't be changed: unless it is already as safe, the run
// doesn't start. A background that stopped mid-run clears them when it
// starts again.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoPrivacy = api;
})(globalThis, () => {
  'use strict';

  const CHROME = [['webRTCIPHandlingPolicy', 'disable_non_proxied_udp'], ['networkPredictionEnabled', false]];
  const FIREFOX = [['peerConnectionEnabled', false], ['networkPredictionEnabled', false]];
  const OURS = ['controllable_by_this_extension', 'controlled_by_this_extension'];

  /** A setting the run can't change. */
  class Locked extends Error {
    constructor(name) {
      super(`another extension holds the browser's ${name} setting, so the run can't turn it off: allow Il Conto to change it, or turn the other extension off`);
      this.name = 'Locked';
      this.code = 'privacy_locked';
    }
  }

  const wanted = (firefox) => (firefox ? FIREFOX : CHROME);

  /** Turns the settings off for a run: answers `restore()`. */
  async function quiet(api, firefox) {
    const set = [];
    const restore = async () => {
      for (const setting of set.splice(0)) await setting.clear({});
    };
    try {
      for (const [name, value] of wanted(firefox)) {
        const setting = api.privacy.network[name];
        const now = await setting.get({});
        if (now.value === value) continue;
        if (!OURS.includes(now.levelOfControl)) throw new Locked(name);
        await setting.set({ value });
        set.push(setting);
      }
    } catch (error) {
      await restore();
      throw error;
    }
    return restore;
  }

  /** Clears what a background that stopped mid-run left set. */
  async function clear(api, firefox) {
    for (const [name] of wanted(firefox)) {
      const setting = api.privacy.network[name];
      if ((await setting.get({})).levelOfControl === 'controlled_by_this_extension') await setting.clear({});
    }
  }

  return { CHROME, FIREFOX, Locked, quiet, clear };
});
