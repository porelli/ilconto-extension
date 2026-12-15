// The release's own check of the catalogue it signed (scripts/verify-catalogue.mjs,
// ADR-1358): the catalogue verifies with the public key alone, its index and
// packs as Il Conto and the extension read them, and anything changed is
// listed; minisign's own command (minisign 2, its Ed25519 key, -E -W) agrees
// when it is installed. Throwaway keys in a temporary folder; synthetic only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as cat from '../scripts/build-catalogue.mjs';
import * as verify from '../scripts/verify-catalogue.mjs';
import { load, ROOT } from './helpers/runner.mjs';

const packs = load('runner/packs.js');

const temps = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-verify-test-'));
  temps.push(dir);
  return dir;
};
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const SEMI = 1795700000;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The bundled adapters' catalogue, signed by `key` (readSecretKey's) into a new folder: its folder. */
function signed(key) {
  const out = path.join(temp(), 'catalogue');
  cat.build({ out, key, maintainers: ['a-maintainer'], reviewers: ['a-reviewer'], sourceRepository: 'https://forge.example/o/ilconto-extension', seconds: SEMI });
  return out;
}

/** A copy of the catalogue `dir`, changed by `change(dir)` and, with `key`, its index signed again. */
function changed(dir, change, key = null) {
  const copy = path.join(temp(), 'changed');
  fs.cpSync(dir, copy, { recursive: true });
  change(copy);
  if (key !== null) fs.writeFileSync(path.join(copy, 'index.json.minisig'), key.sign(fs.readFileSync(path.join(copy, 'index.json')), 'index.json', SEMI));
  return copy;
}

/** Index `index` written in `dir` as the build writes it. */
const writeIndex = (dir, index) => fs.writeFileSync(path.join(dir, 'index.json'), packs.packText(index));

/** Pack `id` of `dir` changed by `change`, and the index's entry for it made to match (its size and SHA-256). */
function changePack(dir, id, change) {
  const index = readJson(path.join(dir, 'index.json'));
  const item = index.packs.find((p) => p.id === id);
  const file = path.join(dir, item.path);
  const bytes = Buffer.from(change(fs.readFileSync(file, 'utf8')));
  fs.writeFileSync(file, bytes);
  Object.assign(item, { sha256: sha256(bytes), size: bytes.length });
  writeIndex(dir, index);
}

test('the catalogue the release signs verifies with its public key alone, and every change to it is listed', async () => {
  const made = cat.newKey();
  const key = cat.readSecretKey(made.key);
  const keys = temp();
  const pub = path.join(keys, 'minisign.pub');
  fs.writeFileSync(pub, made.pub);
  const out = signed(key);
  const { packs: listed } = readJson(path.join(out, 'index.json'));
  assert.deepEqual(await verify.problems(out, pub), []);
  const logs = [];
  const log = (line) => logs.push(line);
  assert.equal(await verify.main([out, pub], { log }), 0);
  assert.deepEqual(logs, [`${out}: index.json verifies with ${pub} (key id ${key.keyId}), and its ${listed.length} packs with it`]);

  // Another key's public half: the signature is refused, naming both keys.
  const other = cat.newKey();
  const otherPub = path.join(keys, 'other.pub');
  fs.writeFileSync(otherPub, other.pub);
  const otherId = cat.readSecretKey(other.key).keyId;
  assert.deepEqual(await verify.problems(out, otherPub), [`index.json.minisig: signed with key ${key.keyId}, not the repository's ${otherId} (the key is ${otherId})`]);
  // The placeholder, or no key: it stops at once.
  const placeholder = path.join(keys, 'placeholder.pub');
  fs.writeFileSync(placeholder, `untrusted comment: ${cat.PLACEHOLDER}, not a key\n${cat.PLACEHOLDER}\n`);
  assert.equal(await verify.main([out, placeholder], { log }), 1);
  assert.equal(logs.pop(), `${placeholder} is still the placeholder: replace it with the catalogue key's public half (README, "Publishing the catalogue")`);
  assert.equal(await verify.main([out], { log }), 2);
  assert.equal(logs.pop(), 'usage: node scripts/verify-catalogue.mjs <catalogue dir> <minisign.pub>');

  const [first, second] = listed;
  // A file gone.
  assert.deepEqual(await verify.problems(changed(out, (d) => fs.rmSync(path.join(d, 'index.json.minisig'))), pub), [`${path.join(temps.at(-1), 'changed')}: no index.json.minisig`]);
  assert.deepEqual(await verify.problems(changed(out, (d) => fs.rmSync(path.join(d, first.path)), key), pub), [`${first.path}: missing`]);
  const unreadable = changed(out, (d) => fs.rmSync(path.join(d, 'index.json')));
  fs.mkdirSync(path.join(unreadable, 'index.json'));
  assert.match((await verify.problems(unreadable, pub))[0], /EISDIR/);
  // The index changed after it was signed, or not JSON, or not Il Conto's index.
  const edited = changed(out, (d) => fs.appendFileSync(path.join(d, 'index.json'), ' '));
  assert.deepEqual(await verify.problems(edited, pub), ["index.json.minisig: the signature doesn't match the file (the key is " + key.keyId + ')']);
  const notJson = await verify.problems(changed(out, (d) => fs.writeFileSync(path.join(d, 'index.json'), '{'), key), pub);
  assert.equal(notJson.length, 1);
  assert.match(notJson[0], /^index\.json: /);
  assert.deepEqual(await verify.problems(changed(out, (d) => writeIndex(d, { packs: 'none' }), key), pub), [
    "index.json: Il Conto's index schema: /: must have required property 'schema_version'",
    "index.json: Il Conto's index schema: /packs: must be array",
  ]);
  // Signed by minisign's legacy (not prehashed) signature, which Il Conto refuses.
  const legacy = changed(out, (d) => {
    const lines = fs.readFileSync(path.join(d, 'index.json.minisig'), 'utf8').split('\n');
    const sig = Buffer.from(lines[1], 'base64');
    sig.write('Ed', 0);
    lines[1] = sig.toString('base64');
    fs.writeFileSync(path.join(d, 'index.json.minisig'), lines.join('\n'));
  });
  assert.equal((await verify.problems(legacy, pub))[0], "index.json.minisig: not minisign's prehashed signature, the only kind Il Conto takes");
  // A pack changed after the index was made: its size and SHA-256.
  const swapped = await verify.problems(changed(out, (d) => fs.appendFileSync(path.join(d, first.path), ' ')), pub);
  assert.deepEqual(swapped, [`${first.path}: ${first.size + 1} bytes, not the index's ${first.size}`, `${first.path}: not the pack the index lists (its SHA-256)`]);
  // Packs that aren't what the index or their own digests say, signed again so only they are wrong.
  const wrong = changed(out, (d) => {
    changePack(d, first.id, (text) => {
      const pack = JSON.parse(text);
      pack.code += '\n// changed';
      delete pack.description;
      pack.id = second.id;
      return packs.packText(pack);
    });
    changePack(d, second.id, (text) => {
      const pack = JSON.parse(text);
      pack.manifest += ' ';
      return packs.packText(pack);
    });
    changePack(d, listed[2].id, () => '{');
    const index = readJson(path.join(d, 'index.json'));
    index.packs[3].type = 'site-recipes';
    writeIndex(d, index);
  }, key);
  const found = await verify.problems(wrong, pub);
  assert.deepEqual(found.filter((p) => p.startsWith(`${first.path}:`)), [
    `${first.path}: its id isn't the index's`,
    `${first.path}: its sha256 isn't its code's`,
    `${first.path}: its package_sha256 isn't its code's and manifest's`,
    `${first.path}: Il Conto's adapters schema: /: must have required property 'description'`,
    `${first.path}: description: no English text`,
  ]);
  assert.deepEqual(found.filter((p) => p.startsWith(`${second.path}:`)), [`${second.path}: its package_sha256 isn't its code's and manifest's`]);
  assert.equal(found.filter((p) => p.startsWith(`${listed[2].path}:`)).length, 1);
  assert.match(found.find((p) => p.startsWith(`${listed[2].path}:`)), /JSON/);
  assert.deepEqual(found.filter((p) => p.startsWith(`${listed[3].path}:`)), [`${listed[3].path}: a site-recipes pack, which the extension's catalogue doesn't publish`]);
  assert.equal(await verify.main([wrong, pub], { log }), 1);
  assert.deepEqual(logs.splice(-found.length), found);
});

/**
 * A catalogue of one test-only entry (Il Conto's synthetic Example Bank) whose
 * entry carries a remote_browser note (Il Conto's ADR-1369), signed by `key`
 * into a new folder: its folder.
 */
function noted(key, note) {
  const root = temp();
  const example = path.join(ROOT, 'tests/fixtures/ilconto/adapters/examples/example-bank');
  fs.cpSync(example, path.join(root, 'adapters', 'example-bank'), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'vendor'), path.join(root, 'vendor'));
  fs.mkdirSync(path.join(root, path.dirname(cat.SCHEMAS)), { recursive: true });
  fs.symlinkSync(path.join(ROOT, cat.SCHEMAS), path.join(root, cat.SCHEMAS));
  fs.mkdirSync(path.join(root, path.dirname(cat.ENTRIES)), { recursive: true });
  const entry = { description: { en: 'Synthetic.' }, icon_origin: 'own', changes: [{ version: '1.0.0', summary: { en: 'First.' } }], remote_browser: note };
  fs.writeFileSync(path.join(root, cat.ENTRIES), JSON.stringify({ adapters: { [readJson(path.join(example, 'adapter.json')).id]: entry } }));
  const out = path.join(temp(), 'catalogue');
  cat.build({ root, out, key, maintainers: ['a-maintainer'], seconds: SEMI });
  return out;
}

test("an adapter's remote_browser note in the signed index verifies, and a note Il Conto would refuse is listed", async () => {
  const made = cat.newKey();
  const key = cat.readSecretKey(made.key);
  const pub = path.join(temp(), 'minisign.pub');
  fs.writeFileSync(pub, made.pub);
  const note = { reason: { en: 'The synthetic bank refuses remote browsers.', pt: 'O banco sintético recusa navegadores remotos.' }, checked: '2026-12-14' };
  const out = noted(key, note);
  const [item] = readJson(path.join(out, 'index.json')).packs;
  assert.deepEqual(item.remote_browser, note);
  assert.equal('remote_browser' in readJson(path.join(out, item.path)), false, 'beside the pack, never in it');
  assert.deepEqual(await verify.problems(out, pub), []);
  // The index's note changed and signed again: each one Il Conto refuses is listed.
  const at = "index.json: Il Conto's index schema: /packs/0/remote_browser";
  const bad = async (change) => verify.problems(changed(out, (d) => {
    const index = readJson(path.join(d, 'index.json'));
    change(index.packs[0].remote_browser);
    writeIndex(d, index);
  }, key), pub);
  assert.deepEqual(await bad((n) => delete n.reason.en), [`${at}/reason: must have required property 'en'`]);
  assert.deepEqual(await bad((n) => Object.assign(n.reason, { nl: 'Geweigerd.' })), [`${at}/reason: must NOT have additional properties`]);
  assert.deepEqual(await bad((n) => Object.assign(n.reason, { en: '  ' })), [`${at}/reason/en: must match pattern "\\S"`]);
  assert.deepEqual(await bad((n) => Object.assign(n.reason, { en: 'x'.repeat(401) })), [`${at}/reason/en: must NOT have more than 400 characters`]);
  assert.deepEqual(await bad((n) => Object.assign(n, { checked: '2026-02-30' })), [`${at}/checked: must match format "date"`]);
  assert.deepEqual(await bad((n) => Object.assign(n, { since: '2026-12-01' })), [`${at}: must NOT have additional properties`]);
});

/** minisign, when it is installed (the release installs it): its path, else null. */
function minisignBin() {
  try {
    execFileSync('minisign', ['-v'], { stdio: 'ignore' });
    return 'minisign';
  } catch {
    return null;
  }
}

test('minisign 2\'s Ed25519 key without a password (minisign -G -E -W) signs the catalogue, and minisign -V -H takes the signature', { skip: minisignBin() === null && 'minisign is not installed' }, async () => {
  const dir = temp();
  const pub = path.join(dir, 'minisign.pub');
  const secret = path.join(dir, 'catalogue.key');
  // A throwaway key, as the README has the operator make the real one. (minisign 0.x has no -E: its keys are Ed25519.)
  try {
    execFileSync('minisign', ['-G', '-E', '-W', '-p', pub, '-s', secret], { stdio: 'ignore' });
  } catch {
    execFileSync('minisign', ['-G', '-W', '-p', pub, '-s', secret], { stdio: 'ignore' });
  }
  const key = cat.readSecretKey(fs.readFileSync(secret, 'utf8'));
  assert.equal(cat.readPublicKeyFile(pub).publicKey, key.publicKey);
  assert.equal(cat.holdTo(key, pub).keyId, key.keyId);
  const out = signed(key);
  assert.deepEqual(await verify.problems(out, pub), []);
  const said = execFileSync('minisign', ['-V', '-H', '-p', pub, '-m', path.join(out, 'index.json'), '-x', path.join(out, 'index.json.minisig')], { encoding: 'utf8' });
  assert.match(said, new RegExp(`Trusted comment: timestamp:${SEMI}\tfile:index\\.json\thashed`));
  // Changed after signing: minisign refuses it too.
  fs.appendFileSync(path.join(out, 'index.json'), ' ');
  assert.throws(() => execFileSync('minisign', ['-V', '-H', '-p', pub, '-m', path.join(out, 'index.json'), '-x', path.join(out, 'index.json.minisig')], { stdio: 'ignore' }));
});
