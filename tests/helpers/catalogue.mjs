// Test helper: signed catalogue repositories, as Il Conto's CI builds them
// (its docs/adapters/catalogue.md): minisign keys and signatures, and packs
// made from Il Conto's synthetic examples (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { ROOT } from './runner.mjs';

export const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'ilconto');

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** A minisign key pair: its public key's base64 line, and a signer of files. */
export function minisignKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const keyId = crypto.randomBytes(8);
  return {
    keyId: Buffer.from(keyId).reverse().toString('hex').toUpperCase(),
    publicKey: b64(Buffer.concat([Buffer.from('Ed'), keyId, raw])),
    /** minisign's signature file for `bytes`: prehashed (BLAKE2b-512, minisign's default) unless `legacy`. */
    sign(bytes, { legacy = false, trusted = 'timestamp:1764000000\tfile:index.json\thashed', keyIdOf = keyId } = {}) {
      const message = legacy ? Buffer.from(bytes) : crypto.createHash('blake2b512').update(bytes).digest();
      const signature = crypto.sign(null, message, privateKey);
      const global = crypto.sign(null, Buffer.concat([signature, Buffer.from(trusted)]), privateKey);
      return `untrusted comment: signature from minisign secret key\n${b64(Buffer.concat([Buffer.from(legacy ? 'Ed' : 'ED'), keyIdOf, signature]))}\ntrusted comment: ${trusted}\n${b64(global)}\n`;
    },
  };
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The package hash of adapter.js `code` and adapter.json's text `manifest` (Il Conto's ADR-1357). */
export const packageSha256 = (code, manifest) => sha256(Buffer.from(`${sha256(Buffer.from(code))}  adapter.js\n${sha256(Buffer.from(manifest))}  adapter.json\n`));

/** An `adapters` pack's adapter.json, read from its text. */
export const manifestOf = (pack) => JSON.parse(pack.manifest);

/**
 * Il Conto's example `which` as an `adapters` pack (adapter.json's text as
 * written, its code and fixtures), changed by `over`: `over.manifest`'s
 * fields merged into adapter.json (then written with two-space indents),
 * or `over.manifestText` as its text,
 * the digests made to match unless `over` gives them.
 */
export function adapterPack(which, over = {}) {
  const dir = path.join(FIXTURES, 'adapters', 'examples', which);
  const file = fs.readFileSync(path.join(dir, 'adapter.json'), 'utf8');
  const manifest = { ...JSON.parse(file), ...(over.manifest || {}) };
  const text = over.manifestText !== undefined ? over.manifestText : over.manifest === undefined ? file : `${JSON.stringify(manifest, null, 2)}\n`;
  const code = over.code !== undefined ? over.code : fs.readFileSync(path.join(dir, 'adapter.js'), 'utf8');
  const version = manifest.version;
  const pack = {
    schema_version: 1,
    type: 'adapters',
    id: manifest.id,
    version,
    licence: 'MIT OR Apache-2.0',
    manifest: text,
    code,
    sha256: sha256(Buffer.from(code)),
    package_sha256: packageSha256(code, text),
    runtime: '0.1.0',
    description: { en: `${manifest.name}: synthetic example.`, fr: `${manifest.name} : exemple synthétique.` },
    review: { state: 'reviewed', reviewers: ['a-reviewer'] },
    changes: [{ version, summary: { en: `Version ${version}.` } }, ...(version === '1.0.0' ? [] : [{ version: '1.0.0', summary: { en: 'First version.' } }])],
    maintainers: ['a-maintainer'],
    source_repository: 'https://forge.example/owner/adapters',
    icon: { media_type: 'image/svg+xml', data: b64('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>') },
    fixtures: { 'harness.json': fs.readFileSync(path.join(dir, 'harness.json'), 'utf8'), 'pages/accounts.html': '<!doctype html><title>Synthetic</title>' },
  };
  const out = { ...pack, ...over, manifest: text };
  delete out.code;
  delete out.manifestText;
  return { ...out, code, sha256: over.sha256 || sha256(Buffer.from(code)), package_sha256: over.package_sha256 || packageSha256(code, text) };
}

/** Il Conto's recipe template for bank.example as a `site-recipes` pack. */
export function recipePack(over = {}) {
  const dir = path.join(FIXTURES, 'docs', 'site-recipes', 'template', 'bank.example');
  const bank = readJson(path.join(dir, 'bank.json'));
  const recipe = readJson(path.join(dir, 'recipe.json'));
  return {
    schema_version: 1,
    type: 'site-recipes',
    id: 'bank.example',
    version: bank.version,
    licence: bank.licence,
    bank: bank.name,
    description: { en: bank.description },
    country: bank.country,
    account_kinds: ['chequing', 'savings', 'credit-card'],
    domains: recipe.domains,
    maintainers: ['example-maintainer'],
    recipe,
    ...over,
  };
}

/**
 * A repository's files at `base` (an https URL ending in /): index.json
 * listing `packs` (each its type/id.json), and its signature by `keys`
 * (unless `signature` is given). Answers { files: Map<url, Buffer>, index }.
 */
export function repositoryFiles(base, keys, packs, { signature, indexOver = (i) => i } = {}) {
  const files = new Map();
  const entries = [];
  for (const pack of packs) {
    const body = Buffer.from(JSON.stringify(pack, null, 2));
    const p = `${pack.type}/${pack.id}.json`;
    files.set(new URL(p, base).href, body);
    entries.push({ type: pack.type, id: pack.id, version: pack.version, schema_version: pack.schema_version, path: p, sha256: sha256(body), size: body.length });
  }
  const index = indexOver({ schema_version: 1, packs: entries });
  const bytes = Buffer.from(JSON.stringify(index, null, 2));
  files.set(new URL('index.json', base).href, bytes);
  files.set(new URL('index.json.minisig', base).href, Buffer.from(signature === undefined ? keys.sign(bytes) : signature(bytes)));
  return { files, index };
}
