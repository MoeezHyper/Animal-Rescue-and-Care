'use strict';
// Shared helpers for the on-device parity tests (plain Node, no dependencies).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');

const FRONTEND = path.resolve(__dirname, '..', '..');
const SRC = path.join(FRONTEND, 'src', 'ondevice');
const ASSETS = path.join(FRONTEND, 'assets', 'models');

/** import() an ESM file from src/ondevice (e.g. 'vision.js'). */
const importSrc = (rel) => import(pathToFileURL(path.join(SRC, rel)).href);

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readJsonGz = (file) => JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));

/** base64 float32 -> Float32Array (own buffer). */
function f32(b64) {
  const buf = Buffer.from(b64, 'base64');
  const out = new Float32Array(buf.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

function sortKeysDeep(v) {
  if (Array.isArray(v)) return v.map(sortKeysDeep);
  if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = sortKeysDeep(v[k]);
    return o;
  }
  return v;
}
const canon = (v) => JSON.stringify(sortKeysDeep(v === undefined ? null : v));

/**
 * Deep comparison with a numeric tolerance. Returns null when equal, else a
 * short description of the first difference.
 */
function diff(got, exp, tol = 0, where = '$') {
  if (typeof exp === 'number' && typeof got === 'number') {
    return Math.abs(got - exp) <= tol ? null : `${where}: ${got} != ${exp}`;
  }
  if (Array.isArray(exp)) {
    if (!Array.isArray(got)) return `${where}: not an array`;
    if (got.length !== exp.length) return `${where}: length ${got.length} != ${exp.length}`;
    for (let i = 0; i < exp.length; i++) {
      const d = diff(got[i], exp[i], tol, `${where}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (exp && typeof exp === 'object') {
    if (!got || typeof got !== 'object') return `${where}: not an object`;
    const ek = Object.keys(exp).sort();
    const gk = Object.keys(got).sort();
    if (ek.join('|') !== gk.join('|')) return `${where}: keys [${gk}] != [${ek}]`;
    for (const k of ek) {
      const d = diff(got[k], exp[k], tol, `${where}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return got === exp ? null : `${where}: ${JSON.stringify(got)} != ${JSON.stringify(exp)}`;
}

/** max |a - b| over two equal-length arrays (Infinity when lengths differ). */
function maxAbsDiff(a, b) {
  if (a.length !== b.length) return Infinity;
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

/** Collects pass/fail results for one suite. */
class Suite {
  constructor(name) {
    this.name = name;
    this.pass = 0;
    this.fail = 0;
    this.skipped = [];
    this.failures = [];
  }

  check(label, ok, detail) {
    if (ok) this.pass++;
    else {
      this.fail++;
      this.failures.push(`${label}${detail ? `: ${detail}` : ''}`);
    }
    return ok;
  }

  skip(label, reason) {
    this.skipped.push(`${label} (${reason})`);
  }
}

/**
 * Locate a model file: frontend/assets/models first, then the export folder
 * given by ONDEVICE_SCRATCH (used while the assets are not generated yet).
 */
function findModelFile(assetName, scratchRel) {
  const a = path.join(ASSETS, assetName);
  if (fs.existsSync(a)) return a;
  const scratch = process.env.ONDEVICE_SCRATCH;
  if (scratch && scratchRel) {
    const s = path.join(scratch, scratchRel);
    if (fs.existsSync(s)) return s;
  }
  return null;
}

module.exports = {
  FRONTEND, SRC, ASSETS, importSrc, readJson, readJsonGz, f32, canon, diff, maxAbsDiff, sortKeysDeep, Suite,
  findModelFile,
};
