#!/usr/bin/env node
'use strict';
/*
 * Writes update.json for the in-app updater (validated by
 * src/services/appUpdateCore.js validateManifest; the updater test suite runs
 * this script and feeds its output to that validator, so CI and app agree).
 *
 *   node scripts/make-update-json.js --apk <file> --version-name 1.0.42 --version-code 1042 \
 *     --tag v1.0.42 --commit <sha> --cert <sha256 hex, colons/spaces allowed> \
 *     --url <apk download url> [--notes-url <url>] [--notes "<text>" | --notes-file <file>] \
 *     [--min-supported 0] [--min-sdk 24] [--package com.animalrescue.care] [--out update.json]
 *
 * Streams the APK through SHA-256 and MD5 (no extra dependencies, Node >= 18).
 */
const crypto = require('crypto');
const fs = require('fs');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) throw new Error(`Unexpected argument: ${a}`);
    const key = a.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for --${key}`);
    out[key] = value;
    i += 1;
  }
  return out;
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const sha = crypto.createHash('sha256');
    const md5 = crypto.createHash('md5');
    let size = 0;
    fs.createReadStream(file)
      .on('data', (chunk) => {
        size += chunk.length;
        sha.update(chunk);
        md5.update(chunk);
      })
      .on('error', reject)
      .on('end', () => resolve({ size, sha256: sha.digest('hex'), md5: md5.digest('hex') }));
  });
}

const normalizeCert = (cert) => {
  const hex = String(cert || '').replace(/^\s*SHA-?256\s*:?/i, '').replace(/[:\s]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('--cert must be a SHA-256 fingerprint (64 hex digits, colons allowed)');
  return hex;
};

const int = (v, name, min) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`--${name} must be an integer >= ${min}`);
  return n;
};

async function makeUpdateJson(args) {
  for (const k of ['apk', 'version-name', 'version-code', 'tag', 'url']) {
    if (!args[k]) throw new Error(`--${k} is required`);
  }
  if (!/^v\d+\.\d+\.\d+$/.test(args.tag)) throw new Error('--tag must look like v1.0.42');
  const { size, sha256, md5 } = await hashFile(args.apk);
  let notes = args.notes || '';
  if (args['notes-file']) notes = fs.readFileSync(args['notes-file'], 'utf8');
  notes = notes.trim();
  if (notes.length > 4000) notes = `${notes.slice(0, 3997)}…`;
  const manifest = {
    schema: 1,
    packageName: args.package || 'com.animalrescue.care',
    versionCode: int(args['version-code'], 'version-code', 1),
    versionName: String(args['version-name']),
    tag: args.tag,
    commit: args.commit || null,
    publishedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    minSdk: int(args['min-sdk'] ?? 24, 'min-sdk', 0),
    minSupportedVersionCode: int(args['min-supported'] ?? 0, 'min-supported', 0),
    apkName: args.url.split('/').pop(),
    apkUrl: args.url,
    size,
    sha256,
    md5,
    signingCertSha256: args.cert ? normalizeCert(args.cert) : null,
    notes,
    notesUrl: args['notes-url'] || null,
  };
  return manifest;
}

module.exports = { makeUpdateJson, normalizeCert, parseArgs };

if (require.main === module) {
  (async () => {
    const args = parseArgs(process.argv.slice(2));
    const manifest = await makeUpdateJson(args);
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    if (args.out) fs.writeFileSync(args.out, text);
    process.stdout.write(text);
  })().catch((e) => {
    console.error(`make-update-json: ${e.message}`);
    process.exit(1);
  });
}
