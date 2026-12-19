#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Builds the extension's signed catalogue (ADR-1016; Il Conto's ADR-0996 and
// its docs/adapters/catalogue.md): the repository Il Conto's instances and
// the extension's catalogue page add, with the bundled adapters as packs.
//
//   ILCONTO_CATALOGUE_KEY_FILE=catalogue.key \
//     node scripts/build-catalogue.mjs --out <dir> --maintainers <account>[,...] \
//       [--reviewers <account>[,...]] [--source-repository <https URL>] [--public-key <minisign.pub>]
//   ILCONTO_CATALOGUE_KEY_FILE=catalogue.key node scripts/build-catalogue.mjs --check-key <minisign.pub>
//   node scripts/build-catalogue.mjs --new-key <path>   (writes <path>.key and <path>.pub)
//
// The key is the file ILCONTO_CATALOGUE_KEY_FILE names, else the text of
// ILCONTO_CATALOGUE_KEY. --public-key signs only with the secret half of
// that public key file (the release's catalogue/minisign.pub, the key Il
// Conto compiles in), and --check-key checks just that, building nothing;
// both refuse catalogue/minisign.pub's placeholder.
//
// From the bundled adapters as the release builds them (adapters/<name>/,
// read as scripts/build-adapters.mjs reads them, their manifests checked by
// Il Conto's pinned runtime), it writes into <out>, which must be new or
// empty:
//
// - adapters/<id>.json, one `adapters` pack per adapter: adapter.json's
//   exact text as its manifest (never re-serialised, so an Il Conto installs
//   the very bytes the store builds bundle, Il Conto's ADR-1357), adapter.js
//   as its code with the code's SHA-256 (the digest the adapter's Details
//   page shows for adapter.js), the package hash of the two as
//   `package_sha256` (runner/packs.js's packageList: what the extension
//   records of an adapter that brought data, ADR-1353), the adapter runtime
//   API's version the pin names as `runtime` (vendor/ilconto/PIN.json), the licence, the
//   description and every version's changes from catalogue/adapters.json
//   (an adapter without its entry, or a version without its change, stops
//   the build), the review (`reviewed` by --reviewers, else `unreviewed`),
//   the maintainers, the source repository, its icon (the file its manifest's
//   `icon` names, Il Conto's ADR-1282) only where its entry says it is the
//   maintainers' own drawing (`icon_origin: "own"`, never the institution's
//   mark: an icon without it stops the build), and every other file of its
//   folder as its synthetic fixtures (UTF-8 text, within Il Conto's limits);
// - index.json listing each pack's type, id, version, schema_version, path,
//   SHA-256 and size, and the `remote_browser` note of an adapter whose entry
//   has one (Il Conto's ADR-1369: the site may refuse remote browsers and
//   works in the extension; `{reason: {en, ...}, checked: "YYYY-MM-DD"}`),
//   which sits in the signed index beside the pack, never in it, so a note
//   changes without a new version. A note Il Conto would refuse (no English,
//   a language other than en, fr, it, de, es and pt, an empty text or one
//   over 400 characters, a day that isn't a date) stops the build;
// - index.json.minisig, minisign's prehashed signature of index.json (the
//   only kind Il Conto takes), by the minisign secret key: an Ed25519 key
//   without a password (`minisign -G -E -W`; minisign 2 makes SLH-DSA keys
//   without -E, which neither this script nor Il Conto reads), or rsign's
//   `generate -W` key (scrypt over the empty password). The key lives only
//   in the release job's secret, CATALOGUE_MINISIGN_KEY (ADR-1358); tests
//   sign with keys of their own.
//
// Every pack and the index are held to Il Conto's schemas as pinned
// (tests/fixtures/ilconto/crates/datapacks/schema, scripts/pin-ilconto.mjs)
// and to the checks the extension's own catalogue reads them with
// (runner/catalogue.js), so what is published is what both readers take.
// Nothing is fetched; the same adapters, entries, key and time give the same
// files.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import Ajv2020 from 'ajv/dist/2020.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { scrypt } from '@noble/hashes/scrypt.js';

import { folders, runtime, runtimeApi } from './build-adapters.mjs';
import { readTables } from './build-locales.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
// The extension's reader words its errors from the word tables (runner/i18n.js), as in the browser.
if (!globalThis.IlContoI18n) {
  globalThis.IlContoLocales = readTables(ROOT);
  globalThis.IlContoI18n = require('../runner/i18n.js');
}
// The packs and index as the person's own published repository writes them too (ADR-1182),
// and the package hash's definition, which the extension's catalogue reads from them.
const packs = require('../runner/packs.js');
if (!globalThis.IlContoPacks) globalThis.IlContoPacks = packs;
const catalogue = require('../runner/catalogue.js');
const keys = require('../runner/keys.js');
const minisign = require('../runner/minisign.js');

/** What the catalogue says of each bundled adapter: its description, changes and its icon's origin. */
export const ENTRIES = 'catalogue/adapters.json';
/** Il Conto's schemas, as pinned. */
export const SCHEMAS = 'tests/fixtures/ilconto/crates/datapacks/schema';
/** The largest pack file Il Conto reads (its MAX_PACK_BYTES), and the extension's catalogue. */
export const PACK_BYTES = catalogue.PACK_BYTES;
/** A package's icon files (Il Conto's ADR-1282): each one's type and largest size. */
const ICONS = { 'icon.png': { type: 'image/png', bytes: 64 * 1024 }, 'icon.svg': { type: 'image/svg+xml', bytes: 32 * 1024 } };

/** A problem with what would be published: every one is listed, by adapter. */
export class CatalogueBuildError extends Error {
  constructor(problems) {
    super(problems.join('\n'));
    this.name = 'CatalogueBuildError';
    this.problems = problems;
  }
}

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
/**
 * `file` read as JSON, or undefined with the problem pushed as `what`'s: a
 * file missing or not JSON is listed with the others, never thrown.
 */
function readInput(file, problems, what) {
  try {
    return readJson(file);
  } catch (error) {
    problems.push(`${what}: ${error.code === 'ENOENT' ? 'missing' : `not readable JSON (${error.message})`}`);
    return undefined;
  }
}
/** A comma-separated list of accounts, as the options give them. */
export const accounts = (text) => String(text || '').split(',').map((s) => s.trim()).filter(Boolean);

// ---- minisign keys and signatures ----

const ALG = Buffer.from('Ed');
const KDF_NONE = Buffer.from([0, 0]);
const KDF_SCRYPT = Buffer.from('Sc');
const CHK = Buffer.from('B2');
/** Ed25519's PKCS #8 prefix: the 32-byte seed follows. */
const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

/** A key id as minisign prints it: its 8 bytes as a little-endian number, in hex. */
const keyIdText = (bytes) => Buffer.from(bytes).reverse().toString('hex').toUpperCase();
/** minisign's key checksum: BLAKE2b-256 of the algorithm, the key id and the secret key. */
const checksum = (keyId, sk) => Buffer.from(blake2b(Buffer.concat([ALG, keyId, sk]), { dkLen: 32 }));

/** libsodium's scrypt parameters, as minisign picks them (runner/keys.js's, shared). */
export const scryptParams = keys.scryptParams;

/**
 * The minisign secret key file `text` (its base64 line, or the whole file),
 * decrypted with `password` when it is encrypted: a signer of files. The
 * catalogue's key has none (the command line gives none); an scrypt one is
 * then opened with the empty password, as `rsign generate -W` writes it. A
 * person's own publishing key passes its passphrase (runner/keys.js).
 */
export function readSecretKey(text, password = '') {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('untrusted comment:'));
  const bytes = lines.length === 1 && /^[A-Za-z0-9+/]+={0,2}$/.test(lines[0]) ? Buffer.from(lines[0], 'base64') : Buffer.alloc(0);
  if (bytes.length !== 158 || !bytes.subarray(0, 2).equals(ALG) || !bytes.subarray(4, 6).equals(CHK)) {
    throw new Error("the catalogue's key isn't a minisign Ed25519 secret key (minisign -G -E -W's .key file)");
  }
  const kdf = bytes.subarray(2, 4);
  // keynum_sk: the key id (8 bytes), the secret key (64) and their checksum (32).
  const keynum = Buffer.from(bytes.subarray(54, 158));
  if (kdf.equals(KDF_SCRYPT)) {
    const { N, r, p } = scryptParams(Number(bytes.readBigUInt64LE(38)), Number(bytes.readBigUInt64LE(46)));
    const stream = scrypt(Buffer.from(password), bytes.subarray(6, 38), { N, r, p, dkLen: keynum.length, maxmem: 2 ** 31 });
    for (let i = 0; i < keynum.length; i += 1) keynum[i] ^= stream[i];
  } else if (!kdf.equals(KDF_NONE)) {
    throw new Error("the catalogue's key is encrypted in a way minisign doesn't write");
  }
  const keyId = keynum.subarray(0, 8);
  const sk = keynum.subarray(8, 72);
  // minisign 0.x writes an unencrypted key's checksum as zeros (minisign -G -W, Ubuntu's 0.12): nothing
  // to check then but that the public half is the secret key's, below.
  const unchecked = kdf.equals(KDF_NONE) && keynum.subarray(72).equals(Buffer.alloc(32));
  if (!unchecked && !checksum(keyId, sk).equals(keynum.subarray(72))) {
    throw new Error("the catalogue's key doesn't open: it has a password (the catalogue's key has none: minisign -G -E -W), or it is damaged");
  }
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([PKCS8, sk.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  const raw = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);
  if (!raw.equals(sk.subarray(32))) throw new Error("the catalogue's key: its public half isn't its secret key's");
  return {
    keyId: keyIdText(keyId),
    publicKey: b64(Buffer.concat([ALG, keyId, raw])),
    /** minisign's prehashed signature file for `bytes` named `file`, at `seconds`. */
    sign(data, file, seconds) {
      const trusted = `timestamp:${seconds}\tfile:${file}\thashed`;
      const signature = crypto.sign(null, crypto.createHash('blake2b512').update(data).digest(), privateKey);
      const global = crypto.sign(null, Buffer.concat([signature, Buffer.from(trusted)]), privateKey);
      return `untrusted comment: signature from minisign secret key\n${b64(Buffer.concat([Buffer.from('ED'), keyId, signature]))}\ntrusted comment: ${trusted}\n${b64(global)}\n`;
    },
  };
}

/** A new unencrypted key pair, as `minisign -G -W` writes it: { key, pub } (the files' text). */
export function newKey(random = crypto.randomBytes) {
  const keyId = random(8);
  const seed = random(32);
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([PKCS8, seed]), format: 'der', type: 'pkcs8' });
  const raw = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);
  const sk = Buffer.concat([seed, raw]);
  const box = Buffer.concat([ALG, KDF_NONE, CHK, Buffer.alloc(32), Buffer.alloc(16), keyId, sk, checksum(keyId, sk)]);
  const id = keyIdText(keyId);
  return {
    key: `untrusted comment: minisign secret key ${id}\n${b64(box)}\n`,
    pub: `untrusted comment: minisign public key ${id}\n${b64(Buffer.concat([ALG, keyId, raw]))}\n`,
  };
}

/** What marks catalogue/minisign.pub as the placeholder the catalogue key's public half replaces. */
export const PLACEHOLDER = 'PLACEHOLDER';

/**
 * The minisign public key file at `file`: { keyId, publicKey } (its base64
 * line). Throws, saying what to do, when it is the placeholder or no key.
 */
export function readPublicKeyFile(file) {
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes(PLACEHOLDER)) {
    throw new Error(`${file} is still the placeholder: replace it with the catalogue key's public half (README, "Publishing the catalogue")`);
  }
  try {
    const { keyId } = minisign.readPublicKey(text);
    return { keyId, publicKey: text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('untrusted comment:'))[0] };
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
}

/** Throws unless `key` (readSecretKey's) is the secret half of the public key file `file`. */
export function holdTo(key, file) {
  const pub = readPublicKeyFile(file);
  if (key.publicKey !== pub.publicKey) {
    throw new Error(`the catalogue's key (key id ${key.keyId}) isn't the secret half of ${file} (key id ${pub.keyId}): nothing is signed`);
  }
  return pub;
}

// ---- the packs ----

/** Il Conto's index and adapters pack schemas, as pinned: a validator of each. */
export function validators(root = ROOT) {
  // Not strict: the schemas are Il Conto's, which ajv's strict mode would lint.
  // Their one format, `date` (a remote_browser note's day), as Il Conto reads it.
  const ajv = new Ajv2020({ allErrors: true, strict: false, formats: { date: isDay } });
  const at = (name) => ajv.compile(readJson(path.join(root, SCHEMAS, name)));
  return { index: at('index.schema.json'), adapters: at('adapters.schema.json') };
}

/** ajv's errors as `where: what` lines. */
const schemaProblems = (errors) => errors.map((e) => `${e.instancePath || '/'}: ${e.message}`);

/**
 * Every file of an adapter's folder but its adapter.json and adapter.js, by
 * relative path (sorted), as text: its synthetic pages and harness files.
 */
export function fixtures(folder, problems, what, icon = null) {
  const out = {};
  const files = fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
    .map((e) => path.relative(folder, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
  for (const name of files) {
    // extension.json is the extension's own (where it runs, scripts/build-adapters.mjs), no fixture.
    if (name === 'adapter.json' || name === 'adapter.js' || name === 'extension.json' || name === icon) continue;
    const full = path.join(folder, name);
    if (!fs.lstatSync(full).isFile()) {
      problems.push(`${what}/${name}: not a file (a fixture is a file of its folder)`);
      continue;
    }
    try {
      out[name] = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(full));
    } catch {
      problems.push(`${what}/${name}: not UTF-8 text (a pack's fixtures are text)`);
    }
  }
  return out;
}

/** The package's icon, the file `file` of `folder` its manifest names: { media_type, data }. */
export function iconOf(folder, file, problems, what) {
  const icon = ICONS[file];
  const full = path.join(folder, String(file));
  if (icon === undefined) problems.push(`${what}: its icon ${file} isn't icon.png or icon.svg`);
  else if (!fs.existsSync(full)) problems.push(`${what}: its icon ${file} isn't in its folder`);
  else if (fs.statSync(full).size > icon.bytes) problems.push(`${what}: its icon ${file} is larger than ${icon.bytes / 1024} KiB`);
  else return { media_type: icon.type, data: b64(fs.readFileSync(full)) };
  return undefined;
}

/** The languages a `remote_browser` note's reason may be in (Il Conto's NOTE_LANGUAGES, ADR-1369). */
export const NOTE_LANGUAGES = ['en', 'fr', 'it', 'de', 'es', 'pt'];
/** The most characters of a note's reason in one language (Il Conto's MAX_REASON_CHARS). */
export const NOTE_CHARS = 400;

/** Whether `text` is a real day, `YYYY-MM-DD`. */
function isDay(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (m === null) return false;
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return day.getUTCFullYear() === Number(m[1]) && day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

/**
 * What Il Conto would refuse in an adapters entry's `remote_browser` note
 * (its crates/datapacks notes.rs and index schema, ADR-1369), each problem
 * naming its field under `at`: none for a good one.
 */
export function remoteBrowserProblems(note, at = 'remote_browser') {
  if (note === null || typeof note !== 'object' || Array.isArray(note)) return [`${at}: not a note ({"reason": {"en": ...}, "checked": "YYYY-MM-DD"})`];
  const problems = Object.keys(note).filter((k) => k !== 'reason' && k !== 'checked').map((k) => `${at}: ${JSON.stringify(k)} isn't one of reason and checked`);
  const { reason, checked } = note;
  if (reason === null || typeof reason !== 'object' || Array.isArray(reason)) {
    problems.push(`${at}.reason: not its text by language`);
  } else {
    if (!Object.prototype.hasOwnProperty.call(reason, 'en')) problems.push(`${at}.reason: no English text`);
    for (const [tag, text] of Object.entries(reason)) {
      if (!NOTE_LANGUAGES.includes(tag)) problems.push(`${at}.reason: ${JSON.stringify(tag)} is not one of ${NOTE_LANGUAGES.join(', ')}`);
      if (typeof text !== 'string' || !/\S/.test(text)) problems.push(`${at}.reason: the ${tag} text is empty`);
      else if ([...text].length > NOTE_CHARS) problems.push(`${at}.reason: the ${tag} text is longer than ${NOTE_CHARS} characters`);
    }
  }
  if (typeof checked !== 'string' || !isDay(checked)) problems.push(`${at}.checked: not a day (YYYY-MM-DD)`);
  return problems;
}

/** `changes`' versions, newest first (each after the next), or a problem. */
function orderProblem(changes, what) {
  for (let i = 1; i < changes.length; i += 1) {
    if (catalogue.compareVersions(changes[i - 1].version, changes[i].version) <= 0) {
      return `${what}: its changes aren't newest first, one per version (${changes[i - 1].version} before ${changes[i].version})`;
    }
  }
  return null;
}

/**
 * One adapter's pack (the folder's adapter.json and adapter.js, its entry),
 * with every problem with it pushed to `problems`: { pack, bytes }, and its
 * entry's `remoteBrowser` note when it has one (for the index, never the
 * pack), or null.
 */
export function packOf({ root, folder, entry, options, check, problems }) {
  const what = path.relative(root, folder) || folder;
  const raw = readInput(path.join(folder, 'adapter.json'), problems, `${what}/adapter.json`);
  if (raw === undefined) return null;
  // Its text as written, which the pack carries and the store builds bundle (scripts/build-adapters.mjs).
  const text = fs.readFileSync(path.join(folder, 'adapter.json'), 'utf8');
  let manifest;
  try {
    manifest = runtime(root).readManifest(raw);
  } catch (error) {
    problems.push(`${what}/adapter.json: ${error.message}`);
    return null;
  }
  let code;
  try {
    code = fs.readFileSync(path.join(folder, 'adapter.js'), 'utf8');
  } catch (error) {
    problems.push(`${what}/adapter.js: ${error.code === 'ENOENT' ? 'missing' : error.message}`);
    return null;
  }
  // null: catalogue/adapters.json itself is unreadable, which is listed once.
  if (entry === null) return null;
  if (entry === undefined) {
    problems.push(`${what}: ${ENTRIES} has no entry for ${manifest.id} (its description and changes)`);
    return null;
  }
  const reviewers = options.reviewers;
  const codeSum = sha256(Buffer.from(code));
  const pack = packs.adapterPack({
    manifest: text,
    code,
    sha256: codeSum,
    packageSha256: sha256(Buffer.from(packs.packageList(codeSum, sha256(Buffer.from(text))))),
    runtime: options.runtime,
    description: entry.description,
    review: reviewers.length > 0 ? { state: 'reviewed', reviewers } : { state: 'unreviewed' },
    changes: entry.changes,
    maintainers: options.maintainers,
    sourceRepository: options.sourceRepository,
  });
  const before = problems.length;
  const note = entry.remote_browser;
  if (note !== undefined) for (const p of remoteBrowserProblems(note)) problems.push(`${what}: ${ENTRIES}'s ${p}`);
  const named = raw.icon === undefined || raw.icon === null ? null : raw.icon;
  if (named !== null) {
    if (entry.icon_origin !== 'own') {
      problems.push(`${what}: its icon ${named} ships only as the maintainers' own drawing, never the institution's mark: say so with "icon_origin": "own" in its entry`);
    } else {
      const icon = iconOf(folder, named, problems, what);
      if (icon !== undefined) pack.icon = icon;
    }
  }
  pack.fixtures = fixtures(folder, problems, what, named);
  const order = Array.isArray(entry.changes) ? orderProblem(entry.changes, what) : null;
  if (order !== null) problems.push(order);
  for (const p of catalogue.adapterPackProblems(pack)) problems.push(`${what}: ${p}`);
  if (!check(pack)) for (const p of schemaProblems(check.errors)) problems.push(`${what}: Il Conto's adapters schema: ${p}`);
  const bytes = Buffer.from(packs.packText(pack));
  if (bytes.length > PACK_BYTES) problems.push(`${what}: its pack is larger than ${PACK_BYTES} bytes`);
  if (problems.length > before) return null;
  return note === undefined ? { pack, bytes } : { pack, bytes, remoteBrowser: note };
}

/**
 * Builds the catalogue of the adapters in `root`'s adapters/ into `out`
 * (new or empty), signed with `key` (readSecretKey's) at `seconds`. Answers
 * { index, packs: { <id>: pack } }; throws CatalogueBuildError with every
 * problem, writing nothing, when one is found.
 */
export function build({ root = ROOT, out, key, maintainers, reviewers = [], sourceRepository = '', seconds = Math.floor(Date.now() / 1000) }) {
  const problems = [];
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) problems.push(`${out}: not empty (the catalogue is built into a new folder)`);
  if (maintainers.length === 0) problems.push('--maintainers: name the forge accounts that maintain the adapters');
  if (sourceRepository !== '' && !/^https:\/\/\S+$/.test(sourceRepository)) problems.push('--source-repository: not an https URL');
  if (problems.length > 0) throw new CatalogueBuildError(problems);
  const file = readInput(path.join(root, ENTRIES), problems, ENTRIES);
  const listed = file?.adapters;
  // Without its entries, every adapter is still checked; none is said to lack one.
  const entries = listed !== null && typeof listed === 'object' && !Array.isArray(listed) ? listed : null;
  if (file !== undefined && entries === null) problems.push(`${ENTRIES}: no \`adapters\` object (each bundled adapter's entry, by id)`);
  const check = validators(root);
  const options = { maintainers, reviewers, sourceRepository, runtime: runtimeApi(root) };
  const built = [];
  const seen = new Set();
  for (const folder of folders(root, '')) {
    // An adapter.json that doesn't read is packOf's problem; it has no id to hold.
    let id;
    try {
      id = readJson(path.join(folder, 'adapter.json')).id;
    } catch {
      id = undefined;
    }
    // An index lists one pack per id.
    if (id !== undefined && seen.has(id)) {
      problems.push(`${path.relative(root, folder)}: a second adapter ${id}`);
      continue;
    }
    seen.add(id);
    const entry = entries === null ? null : Object.prototype.hasOwnProperty.call(entries, id) ? entries[id] : undefined;
    const made = packOf({ root, folder, entry, options, check: check.adapters, problems });
    if (made !== null) built.push(made);
  }
  for (const id of Object.keys(entries ?? {})) if (!seen.has(id)) problems.push(`${ENTRIES}: ${id} is no bundled adapter's`);
  if (problems.length > 0) throw new CatalogueBuildError(problems);

  built.sort((a, b) => (a.pack.id < b.pack.id ? -1 : 1));
  const index = packs.indexOf(built.map(({ pack, bytes, remoteBrowser }) => ({ pack, sha256: sha256(bytes), size: bytes.length, remoteBrowser })));
  // The index's fields are the packs' own, which passed their schema (the
  // tests hold the index to Il Conto's index schema too).
  const indexBytes = Buffer.from(packs.packText(index));
  fs.mkdirSync(path.join(out, 'adapters'), { recursive: true });
  for (const { pack, bytes } of built) fs.writeFileSync(path.join(out, 'adapters', `${pack.id}.json`), bytes);
  fs.writeFileSync(path.join(out, 'index.json'), indexBytes);
  fs.writeFileSync(path.join(out, 'index.json.minisig'), key.sign(indexBytes, 'index.json', seconds));
  return { index, packs: Object.fromEntries(built.map(({ pack }) => [pack.id, pack])) };
}

/** The command line (see the header). Answers the exit code. */
export function main(argv, { env = process.env, root = ROOT, log = console.error, now = () => Date.now() } = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        out: { type: 'string' },
        maintainers: { type: 'string' },
        reviewers: { type: 'string' },
        'source-repository': { type: 'string' },
        'public-key': { type: 'string' },
        'check-key': { type: 'string' },
        'new-key': { type: 'string' },
      },
    }));
  } catch (error) {
    log(error.message);
    return 2;
  }
  const checking = values['check-key'] !== undefined;
  const missing = values['new-key'] === undefined && (values.out === undefined && !checking
    ? 'name the folder to build into: --out <dir>'
    : !env.ILCONTO_CATALOGUE_KEY_FILE && !env.ILCONTO_CATALOGUE_KEY
      ? "set ILCONTO_CATALOGUE_KEY_FILE to the minisign secret key's file (or ILCONTO_CATALOGUE_KEY to its text) that signs the index"
      : null);
  if (missing) {
    log(missing);
    return 2;
  }
  try {
    if (values['new-key'] !== undefined) {
      const made = newKey();
      // Never over a key that is there.
      fs.writeFileSync(`${values['new-key']}.key`, made.key, { mode: 0o600, flag: 'wx' });
      fs.writeFileSync(`${values['new-key']}.pub`, made.pub, { flag: 'wx' });
      log(`wrote ${values['new-key']}.key and ${values['new-key']}.pub (unencrypted: keep the .key secret)`);
      return 0;
    }
    const key = readSecretKey(env.ILCONTO_CATALOGUE_KEY_FILE ? fs.readFileSync(env.ILCONTO_CATALOGUE_KEY_FILE, 'utf8') : env.ILCONTO_CATALOGUE_KEY);
    if (checking) {
      holdTo(key, values['check-key']);
      log(`the catalogue's key is ${values['check-key']}'s (key id ${key.keyId})`);
      return 0;
    }
    if (values['public-key'] !== undefined) holdTo(key, values['public-key']);
    const { index } = build({
      root,
      out: values.out,
      key,
      maintainers: accounts(values.maintainers),
      reviewers: accounts(values.reviewers),
      sourceRepository: values['source-repository'] || '',
      seconds: Math.floor(now() / 1000),
    });
    log(`built ${index.packs.length} adapters into ${values.out}, signed by key ${key.keyId}`);
    return 0;
  } catch (error) {
    log(error.message);
    return 1;
  }
}

/* node:coverage ignore next 3 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
