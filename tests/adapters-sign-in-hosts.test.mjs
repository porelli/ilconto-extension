// SPDX-License-Identifier: AGPL-3.0-or-later
// What the packs' sign-ins need in Il Conto's own browser, which lets a
// session reach only a pack's hosts, its institutions' domains and its third
// parties (the operator's sweep of 2026-12-14, sign-in sessions only).
//
// - ThreatMetrix: BMO's, TD's, Costco's and PC iD's sign-ins run its device
//   check. Its script comes from a host of the bank's own (content22.bmo.com,
//   tmx.td.com, h.costco.com, CNAMEs of h-<org>.online-metrix.net), and its
//   check.js then reaches ThreatMetrix's own hosts: h.online-metrix.net,
//   h64.online-metrix.net, <org><session>sac.d.aa.online-metrix.net (one per
//   session) and aa.online-metrix.net (a TURN server). So the pattern is the
//   wildcard, and during a run it may load only scripts. TD's own copy also
//   sends a WebRTC beacon, TURN over TCP to aa.online-metrix.net:3478: Il
//   Conto's browser refuses that port (80 and 443 only) and, since its
//   fix/session-hosts, no longer offers the host as one to allow.
// - BMO: its sign-in also runs Arkose Labs' bot check from its own Arkose
//   host, bmo-api.arkoselabs.com (the operator's session, 2026-12-17), a
//   puzzle the person solves when it shows one. Only that host, not the
//   page's consent banner (cdn.cookielaw.org) nor its metrics (Dynatrace).
// - Canada Life: its Auth0 sign-in is on secureme.canadalife.com (its own
//   domain), which draws with cdn.auth0.com's style sheet and script.
// - Fidelity: netbenefitsww.fidelity.com's root is an empty page (a blank
//   white page in the remote browser); its stock plan pages send a signed-out
//   visit to NetBenefits' sign-in (nb.fidelity.com) and back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTERS, runtime } from './helpers/harness-x4.mjs';

const manifest = (name) => JSON.parse(fs.readFileSync(path.join(ADAPTERS, name, 'adapter.json'), 'utf8'));
const TMX = '*.online-metrix.net';

test("ThreatMetrix's hosts for the sign-ins that run it, scripts only during a run, never its lookalikes", () => {
  for (const [name, version] of [['bmo', '1.1.4'], ['td-easyweb', '1.2.3'], ['td-webbroker', '1.0.1'], ['costco', '1.0.4'], ['loblaw', '1.0.11'], ['fidelity', '1.1.3']]) {
    const m = manifest(name);
    assert.equal(m.version, version, name);
    const tmx = m.third_parties.filter((p) => p.domain === TMX);
    assert.equal(tmx.length, 1, name);
    assert.equal(tmx[0].may, undefined, `${name}: scripts only`);
    assert.match(tmx[0].purpose, /^ThreatMetrix \(LexisNexis Risk Solutions\), the anti-fraud check of your device/, name);
    assert.ok(m.third_parties.length <= 8, name);
    const parties = m.third_parties.map((p) => p.domain);
    for (const host of ['h.online-metrix.net', 'h64.online-metrix.net', 'aa.online-metrix.net', 'sac-canary-h.online-metrix.net', 'orgsession0123sac.d.aa.online-metrix.net']) {
      assert.ok(runtime.hostAllowed(parties, host), `${name}: ${host}`);
    }
    for (const host of ['online-metrix.net', 'h.online-metrix.net.evil.example', 'evil-online-metrix.net']) {
      assert.equal(runtime.hostAllowed(parties, host), false, `${name}: ${host}`);
    }
  }
  // The others' sign-ins don't run it.
  for (const name of ['canada-life', 'aliexpress']) assert.ok(!(manifest(name).third_parties || []).some((p) => p.domain === TMX), name);
});

test("BMO: Arkose Labs' host of its own for the sign-in's bot check, scripts only during a run, not its consent banner nor metrics", () => {
  const m = manifest('bmo');
  assert.equal(m.version, '1.1.4');
  assert.deepEqual(m.third_parties.map((p) => [p.domain, p.may]), [[TMX, undefined], ['bmo-api.arkoselabs.com', undefined]]);
  assert.match(m.third_parties[1].purpose, /^Arkose Labs, the bot check of BMO's sign-in/);
  const parties = m.third_parties.map((p) => p.domain);
  assert.equal(runtime.hostAllowed(parties, 'bmo-api.arkoselabs.com'), true);
  for (const host of ['arkoselabs.com', 'client-api.arkoselabs.com', 'evil-api.arkoselabs.com', 'cdn.cookielaw.org', 'bf80996fas.bf.dynatrace.com']) {
    assert.equal(runtime.hostAllowed(parties, host), false, host);
  }
});

test("Canada Life: Auth0's file host alone, not its tenants, nor the page's trackers and tag managers", () => {
  const m = manifest('canada-life');
  assert.equal(m.version, '1.1.2');
  assert.deepEqual(m.third_parties.map((p) => [p.domain, p.may]), [['cdn.auth0.com', undefined]]);
  const parties = m.third_parties.map((p) => p.domain);
  assert.equal(runtime.hostAllowed(parties, 'cdn.auth0.com'), true);
  for (const host of ['canadalife.auth0.com', 'auth0.com', 'cdn.launchdarkly.com', 'cdn.cookielaw.org', 'assets.adobedtm.com', 'www.googletagmanager.com']) {
    assert.equal(runtime.hostAllowed(parties, host), false, host);
  }
});

test('Fidelity: Sign in opens its stock plan pages, which send a signed-out visit to sign in, not its empty root', () => {
  const m = manifest('fidelity');
  assert.equal(m.version, '1.1.3');
  const url = new URL(m.sign_in_url);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.hostname, m.hosts[0].host);
  assert.equal(url.pathname, '/mybenefitsww/');
  // ThreatMetrix alone (the operator's session, 2026-12-16): not the
  // page's tag manager (nexus.ensighten.com) nor its feature flags
  // (*.launchdarkly.com).
  const parties = m.third_parties.map((p) => p.domain);
  assert.deepEqual(parties, ['*.online-metrix.net']);
  for (const host of ['nexus.ensighten.com', 'app.launchdarkly.com', 'events.launchdarkly.com']) {
    assert.equal(runtime.hostAllowed(parties, host), false, host);
  }
});
