// SPDX-License-Identifier: AGPL-3.0-or-later
// The bundled adapters (adapters/<name>/, ADR-1003 and ADR-1004), by the
// stream that ported them. Each stream wrote its own harness and suites, run
// in parallel and merged as they were (ADR-1003, "One layout, a harness per
// stream"): its harness (tests/helpers/harness-<stream>.mjs), its
// whole-adapter suite (tests/adapters-<stream>.test.mjs; X-4's are its
// tests/adapter-<name>.test.mjs) and its browser suite
// (tests/browser/bundled-<stream>.e2e.mjs; X-4's tests/browser/stores.e2e.mjs)
// each run the adapters listed here for it. Every other folder of adapters/
// is a submitted one (ADR-1183 decision 4: "Submit to Il Conto" adds its
// folder and nothing here), run by the submissions' harness and suites
// (tests/helpers/harness-submitted.mjs, tests/adapters-submitted.test.mjs,
// tests/browser/bundled-submitted.e2e.mjs) until a maintainer gives it a
// stream of its own. The tree check (tests/identity-build.test.mjs) holds
// every folder to exactly one stream, so no adapter goes untested. Reads only
// adapters/'s folder names: the browser tests read it too.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ADAPTERS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'adapters');

const PORTED = {
  x3a: ['bmo', 'ctfs', 'tangerine', 'td-easyweb', 'td-webbroker'],
  x3b: ['australiansuper', 'bil', 'bitstamp', 'canada-life', 'canada-life-benefits', 'commbank', 'eurorisparmio', 'ing-au', 'selfwealth', 'ubank', 'vanguard-au'],
  x3c: ['fidelity', 'morgan-stanley', 'wealthsimple'],
  x4: ['aliexpress', 'amazon-ca', 'amazon-com', 'amazon-com-au', 'amazon-de', 'amazon-fr', 'amazon-it', 'costco', 'loblaw'],
};

/** The folders of `dir` none of `streams` lists: the submitted adapters, sorted. */
export function submitted(dir = ADAPTERS, streams = PORTED) {
  const listed = new Set(Object.values(streams).flat());
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !listed.has(e.name)).map((e) => e.name).sort();
}

export const STREAMS = { ...PORTED, submitted: submitted() };

/** Every bundled adapter's folder name, sorted. */
export const ALL = Object.values(STREAMS).flat().sort();
