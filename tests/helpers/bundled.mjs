// SPDX-License-Identifier: AGPL-3.0-or-later
// The bundled adapters (adapters/<name>/, ADR-1003 and ADR-1004), by the
// stream that ported them. Each stream wrote its own harness and suites, run
// in parallel and merged as they were (ADR-1003, "One layout, a harness per
// stream"): its harness (tests/helpers/harness-<stream>.mjs), its
// whole-adapter suite (tests/adapters-<stream>.test.mjs; X-4's are its
// tests/adapter-<name>.test.mjs) and its browser suite
// (tests/browser/bundled-<stream>.e2e.mjs; X-4's tests/browser/stores.e2e.mjs)
// each run the adapters listed here for it. The tree check
// (tests/identity-build.test.mjs) holds every folder of adapters/ to exactly
// one stream, so no adapter goes untested. Loads nothing else: the browser
// tests read it too.

export const STREAMS = {
  x3a: ['bmo', 'ctfs', 'tangerine', 'td-easyweb', 'td-webbroker'],
  x3b: ['australiansuper', 'bil', 'bitstamp', 'canada-life', 'commbank', 'eurorisparmio', 'ing-au', 'selfwealth', 'ubank', 'vanguard-au'],
  x3c: ['fidelity', 'morgan-stanley', 'wealthsimple'],
  x4: ['aliexpress', 'amazon-ca', 'amazon-com', 'amazon-com-au', 'amazon-de', 'amazon-fr', 'amazon-it', 'costco', 'loblaw'],
};

/** Every bundled adapter's folder name, sorted. */
export const ALL = Object.values(STREAMS).flat().sort();
