// Dev self-test logic: run bundled fixtures through the on-device pipelines and
// compare with the expected answers. Pure (the runner takes its dependencies as
// arguments) so the comparison rules are unit-tested in Node; the screen
// (src/screens/dev/OnDeviceSelfTestScreen.jsx) only renders it.
//
// What a case is compared against (`reference`, see referenceOf):
//   server            image + audio cases: the Flask server's own response (ai-services/app.py
//                     with the original .pt / Keras / sklearn models) for the same file, so a
//                     PASS is server parity within the case tolerance;
//   device-recording  document cases: ML Kit / PdfBox output recorded on a device, run through
//                     the server's parser. Their `server` block (RapidOCR on the server) is
//                     reported separately as a server-parity note (serverParity), never failed.
//
// Two expected.json layouts are understood:
//
// 1. Case list (written by ai-services/mobile_export/make_expected.py):
//      { version: 1, cases: [{ id, fixture, file, mimeType,
//                              call: { fn: 'detectBreed'|'detectEyeDisease'|'detectEmotion'|'extractDocument', species },
//                              expected: { ok: true, result } | { ok: false, code, message, userError, status, body },
//                              tolerance: {...} }] }
//    `fixture` is the fixture's `key` in __fixtures__/index.js (id + '.wav' / '.m4a' for audio).
//    Tolerances (see make_expected.py tolerance_for / ocr_case):
//      errors:   code (or one of acceptCodes) + message exact; body fields in `exact`
//                exact; numeric body extras within scoreAbs
//      breed:    fields in `exact` exact; scores within scoreAbs; top_breeds /
//                top_predictions entries below topBreedsMinConfidence optional
//      eye/emotion: fields in `exact` exact; confidence + every probability within
//                scoreAbs; audio_duration_seconds within durationAbs
//      ocr:      structured fields in structuredExact exact; structuredInformational
//                ones reported as warnings; text CER <= cerMax;
//                `exact` fields exact; confidence within confidenceAbs; summary
//                exact when summaryExact. Plus the case's `truth` block (the
//                document's real content): fields in truth.enforce must match
//                (see truthMatches), the rest are reported as warnings.
//
// 2. Keyed by fixture id (older contract):
//      fixture  { id, kind: 'breed'|'eye'|'emotion'|'ocr'|'gate', species, mime, asset }
//      expected[id] = { expect: {...}, tolerance: {...} }  - subset match, see evaluateCase.

const DEFAULT_TOLERANCE = { confidence: 0.02, cer: 0.02, number: 1e-6, audio_duration_seconds: 0.02, arrays: 'top' };
const CONFIDENCE_KEY = /confidence|prob|score/i;
const PROBABILITY_MAPS = ['all_emotions', 'all_diseases'];
const TOP_LISTS = ['top_breeds', 'top_predictions'];
const NUMERIC_ERROR_EXTRAS = ['classifier_confidence', 'detection_confidence', 'confidence'];

/** API function name -> fixture kind shown in the UI. */
export const KIND_OF_FN = {
  detectBreed: 'breed',
  detectEyeDisease: 'eye',
  detectEmotion: 'emotion',
  extractDocument: 'ocr',
  detectImageSpecies: 'gate',
  detectAudioSpecies: 'gate',
};

// ─── What the expectation is (server output vs device recording) ─────────────

/** 'server' | 'device-recording' | 'device-reference' for an expected.json v1 case. */
export function referenceOf(entry) {
  if (!entry) return null;
  if (typeof entry.reference === 'string') return entry.reference;
  if (entry.call && entry.call.fn === 'extractDocument') return 'device-recording';
  return 'device-reference';
}

export const REFERENCE_LABELS = {
  server: 'the server’s own output (app.py with the original models)',
  'device-recording': 'recorded on-device OCR output run through the server’s parser',
  'device-reference': 'the Python reference of the on-device pipeline',
};

/**
 * One line for the screen header: what each group of cases is compared against.
 * e.g. "24 image/audio cases vs the server’s own output (…); 6 document cases vs recorded …"
 */
export function describeReferences(expected) {
  const cases = expected && Array.isArray(expected.cases) ? expected.cases : [];
  if (!cases.length) return 'Results are compared with the bundled expected answers.';
  const groups = new Map();
  for (const c of cases) {
    const ref = referenceOf(c);
    const kind = c.call && c.call.fn === 'extractDocument' ? 'document' : 'image/audio';
    const key = `${ref}|${kind}`;
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  const parts = [...groups.entries()].map(([key, n]) => {
    const [ref, kind] = key.split('|');
    return `${n} ${kind} case${n === 1 ? '' : 's'} vs ${REFERENCE_LABELS[ref] || ref}`;
  });
  return `Compared with: ${parts.join('; ')}.`;
}

function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

/**
 * Server-parity note for one result, or null when the case has no server data.
 *   server-referenced cases: the verdict itself (expected IS the server's output);
 *   document cases: structured fields equal to the server's (RapidOCR) result.
 * Returns { same: boolean, detail: string }.
 */
export function serverParity(entry, res, verdict) {
  if (!entry || !res) return null;
  if (referenceOf(entry) === 'server') {
    const v = verdict || evaluateCaseV1(entry, res);
    return { same: v.pass, detail: v.pass ? 'same as server' : 'differs from server' };
  }
  const srv = entry.server;
  if (!srv || !srv.body) return null;
  if (srv.status !== 200) {
    const accept = [srv.body.code, ...(((entry.tolerance || {}).acceptCodes) || [])];
    const same = !res.ok && accept.includes(res.code);
    return { same, detail: same ? `server also rejects (${srv.body.code})` : `server: ${srv.body.code}` };
  }
  if (!res.ok) return { same: false, detail: `server succeeds, device ${res.code}` };
  const mine = (res.result && res.result.structured) || {};
  const theirs = srv.body.structured || {};
  const keys = [...new Set([...Object.keys(mine), ...Object.keys(theirs)])];
  const equal = keys.filter((k) => stableJson(mine[k]) === stableJson(theirs[k])).length;
  return { same: equal === keys.length, detail: `server fields equal ${equal}/${keys.length}` };
}

/** Character error rate: Levenshtein(got, expected) / len(expected). */
export function charErrorRate(got, expected) {
  const a = String(got || '');
  const b = String(expected || '');
  if (!b.length) return a.length ? 1 : 0;
  let prev = new Int32Array(b.length + 1);
  let cur = new Int32Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[b.length] / b.length;
}

const short = (v) => {
  const s = JSON.stringify(v);
  return s && s.length > 80 ? `${s.slice(0, 77)}...` : s;
};

const has = (o, k) => Boolean(o) && Object.prototype.hasOwnProperty.call(o, k);

// ─── Case list schema (expected.json version 1) ───────────────────────────────

/**
 * Deep comparison: strings/booleans/null exact, numbers within `numTol`, object
 * key sets equal, arrays same length. Pushes readable problems.
 */
function deepClose(got, exp, path, numTol, problems) {
  if (typeof exp === 'number') {
    if (typeof got !== 'number' || !(Math.abs(got - exp) <= numTol)) {
      problems.push(`${path}: ${short(got)} vs ${exp}${numTol ? ` (±${numTol})` : ''}`);
    }
    return;
  }
  if (exp === null || typeof exp !== 'object') {
    if (got !== exp) problems.push(`${path}: ${short(got)} vs ${short(exp)}`);
    return;
  }
  if (Array.isArray(exp)) {
    if (!Array.isArray(got)) problems.push(`${path}: ${short(got)} vs a list`);
    else if (got.length !== exp.length) problems.push(`${path}: ${got.length} items vs ${exp.length}`);
    else exp.forEach((e, i) => deepClose(got[i], e, `${path}[${i}]`, numTol, problems));
    return;
  }
  if (!got || typeof got !== 'object' || Array.isArray(got)) {
    problems.push(`${path}: ${short(got)} vs an object`);
    return;
  }
  const extra = Object.keys(got).filter((k) => !has(exp, k));
  if (extra.length) problems.push(`${path}: unexpected ${extra.join(', ')}`);
  for (const k of Object.keys(exp)) {
    if (!has(got, k)) problems.push(`${path}.${k}: missing`);
    else deepClose(got[k], exp[k], `${path}.${k}`, numTol, problems);
  }
}

/**
 * Ranked list (top_breeds / top_predictions): every entry at or above `minConf`
 * on either side must appear on the other side (matched by breed) with its
 * fields equal and confidence within `scoreAbs`; weaker entries are optional.
 * The first entry must be the same breed.
 */
function compareTopList(got, exp, path, tol, problems) {
  if (!Array.isArray(got)) {
    problems.push(`${path}: not a list`);
    return;
  }
  const minConf = typeof tol.topBreedsMinConfidence === 'number' ? tol.topBreedsMinConfidence : 0;
  const keyOf = (e) => (e && typeof e === 'object' ? e.breed : e);
  if (exp.length && (!got.length || keyOf(got[0]) !== keyOf(exp[0]))) {
    problems.push(`${path}[0]: ${short(got[0] && keyOf(got[0]))} vs ${short(keyOf(exp[0]))}`);
  }
  const strong = (e) => e && typeof e.confidence === 'number' && e.confidence >= minConf;
  for (const e of exp) {
    const g = got.find((x) => keyOf(x) === keyOf(e));
    if (!g) {
      if (strong(e)) problems.push(`${path}: missing ${keyOf(e)}`);
      continue;
    }
    deepClose(g, e, `${path}[${keyOf(e)}]`, tol.scoreAbs, problems);
  }
  for (const g of got) {
    if (strong(g) && !exp.some((e) => keyOf(e) === keyOf(g))) problems.push(`${path}: unexpected ${keyOf(g)}`);
  }
}

/**
 * Messages are compared exactly, except that numbers inside them (e.g. the
 * "(40.0%)" in LOW_CONFIDENCE) may differ by the score tolerance.
 */
function messagesMatch(got, exp, scoreAbs) {
  if (got === exp) return true;
  if (typeof got !== 'string' || typeof exp !== 'string') return false;
  const NUM = /-?\d+(?:\.\d+)?/g;
  if (got.replace(NUM, '#') !== exp.replace(NUM, '#')) return false;
  const a = got.match(NUM) || [];
  const b = exp.match(NUM) || [];
  // A percentage moves 100x as much as the probability it prints.
  const slack = Math.max(scoreAbs || 0, 0) * 100 + 0.051;
  return a.every((n, i) => Math.abs(Number(n) - Number(b[i])) <= slack);
}

function evaluateFailureV1(exp, tol, res, problems) {
  const scoreAbs = typeof tol.scoreAbs === 'number' ? tol.scoreAbs : DEFAULT_TOLERANCE.confidence;
  if (res.ok) {
    problems.push(`expected ${exp.code}, got success: ${short(res.result)}`);
    return;
  }
  const codes = Array.isArray(tol.acceptCodes) && tol.acceptCodes.length ? tol.acceptCodes : [exp.code];
  if (!codes.includes(res.code)) problems.push(`code ${res.code} vs ${codes.join('|')}${res.fallback ? ' (fallback)' : ''}`);
  if (!messagesMatch(res.message, exp.message, scoreAbs)) problems.push(`message: ${short(res.message)}`);
  if (typeof exp.userError === 'boolean' && res.userError !== exp.userError) problems.push(`userError ${res.userError}`);
  if (exp.status && res.status && res.status !== exp.status) problems.push(`status ${res.status} vs ${exp.status}`);
  const body = exp.body || {};
  const got = res.body || {};
  for (const k of tol.exact || []) {
    if (k === 'code' || k === 'message' || !has(body, k)) continue;
    deepClose(got[k], body[k], `$.body.${k}`, 0, problems);
  }
  for (const k of NUMERIC_ERROR_EXTRAS) {
    if (typeof body[k] === 'number') deepClose(got[k], body[k], `$.body.${k}`, scoreAbs, problems);
  }
}

function evaluateOcrV1(exp, tol, got, problems, warnings) {
  const st = exp.structured || {};
  const gotSt = got.structured || {};
  const exactKeys = Array.isArray(tol.structuredExact) ? tol.structuredExact : Object.keys(st);
  for (const k of exactKeys) {
    if (!has(gotSt, k)) problems.push(`$.structured.${k}: missing`);
    else deepClose(gotSt[k], st[k], `$.structured.${k}`, 0, problems);
  }
  // Fields the recogniser may legitimately read differently (e.g. a phone
  // photo's medication table): compared and reported, never a failure.
  const informational = Array.isArray(tol.structuredInformational) ? tol.structuredInformational : [];
  for (const k of informational) {
    if (exactKeys.includes(k)) continue;
    if (!has(gotSt, k) && !has(st, k)) continue;
    if (!has(gotSt, k)) warnings.push(`$.structured.${k}: missing`);
    else if (!has(st, k)) warnings.push(`$.structured.${k}: unexpected`);
    else deepClose(gotSt[k], st[k], `$.structured.${k}`, 0, warnings);
  }
  const extra = Object.keys(gotSt).filter((k) => !has(st, k) && !informational.includes(k));
  if (extra.length) problems.push(`$.structured: unexpected ${extra.join(', ')}`);
  const cerMax = typeof tol.cerMax === 'number' ? tol.cerMax : DEFAULT_TOLERANCE.cer;
  const cer = charErrorRate(got.text, exp.text);
  if (cer > cerMax) problems.push(`$.text: CER ${(cer * 100).toFixed(1)}% > ${(cerMax * 100).toFixed(1)}%`);
  for (const k of tol.exact || []) if (has(exp, k)) deepClose(got[k], exp[k], `$.${k}`, 0, problems);
  if (typeof exp.confidence === 'number') {
    const t = typeof tol.confidenceAbs === 'number' ? tol.confidenceAbs : 0.05;
    // null: this platform's recogniser gives no score (ML Kit on iOS).
    if (got.confidence === null) warnings.push('$.confidence: not reported by this recogniser');
    else deepClose(got.confidence, exp.confidence, '$.confidence', t, problems);
  }
  if (tol.summaryExact && has(exp, 'summary')) deepClose(got.summary, exp.summary, '$.summary', 0, problems);
  const missing = Object.keys(exp).filter((k) => !has(got, k));
  if (missing.length) problems.push(`$: missing ${missing.join(', ')}`);
}

function evaluateSuccessV1(fn, exp, tol, got, problems, warnings) {
  if (!got || typeof got !== 'object') {
    problems.push('empty result');
    return;
  }
  if (fn === 'extractDocument') {
    evaluateOcrV1(exp, tol, got, problems, warnings);
    return;
  }
  const scoreAbs = typeof tol.scoreAbs === 'number' ? tol.scoreAbs : DEFAULT_TOLERANCE.confidence;
  const exact = new Set(tol.exact || []);
  const extra = Object.keys(got).filter((k) => !has(exp, k));
  if (extra.length) problems.push(`$: unexpected ${extra.join(', ')}`);
  for (const k of Object.keys(exp)) {
    const path = `$.${k}`;
    if (!has(got, k)) problems.push(`${path}: missing`);
    else if (exact.has(k)) deepClose(got[k], exp[k], path, scoreAbs, problems); // labels; numbers inside within scoreAbs
    else if (TOP_LISTS.includes(k) && Array.isArray(exp[k])) compareTopList(got[k], exp[k], path, tol, problems);
    else if (k === 'audio_duration_seconds') {
      const t = typeof tol.durationAbs === 'number' ? tol.durationAbs : DEFAULT_TOLERANCE.audio_duration_seconds;
      deepClose(got[k], exp[k], path, t, problems);
    } else deepClose(got[k], exp[k], path, scoreAbs, problems); // confidence, all_* maps, advice text, ...
  }
}

const truthText = (v) => String(v).replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').trim();

/** Ground-truth comparison (same rule as make_expected.py truth_matches). */
export function truthMatches(key, want, got) {
  if (got === undefined || got === null) return false;
  if (key === 'medications') {
    const pair = (m) => `${truthText((m && m.name) || '').toLowerCase()}|${String((m && m.dosage) || '').replace(/\s+/g, '').toLowerCase()}`;
    return Array.isArray(got) && JSON.stringify(want.map(pair).sort()) === JSON.stringify(got.map(pair).sort());
  }
  if (typeof want === 'number') return typeof got === 'number' && Math.abs(got - want) < 0.011;
  if (Array.isArray(want)) {
    const norm = (list) => list.map((x) => truthText(x).toLowerCase()).sort();
    return Array.isArray(got) && JSON.stringify(norm(want)) === JSON.stringify(norm(got));
  }
  return truthText(got) === truthText(want);
}

function evaluateOcrTruth(truth, got, problems, warnings) {
  const fields = (truth && truth.fields) || {};
  const enforce = new Set(Array.isArray(truth && truth.enforce) ? truth.enforce : []);
  const st = (got && got.structured) || {};
  for (const k of Object.keys(fields)) {
    if (truthMatches(k, fields[k], st[k])) continue;
    const msg = `truth.${k}: ${short(st[k])} vs ${short(fields[k])}`;
    if (enforce.has(k)) problems.push(msg);
    else warnings.push(`${msg} (known engine misread)`);
  }
}

/**
 * Judge a Result against one expected.json v1 case.
 * Returns { pass, problems, warnings } (warnings never fail a case).
 */
export function evaluateCaseV1(entry, res) {
  const problems = [];
  const warnings = [];
  const exp = (entry && entry.expected) || {};
  const tol = (entry && entry.tolerance) || {};
  const fn = entry && entry.call ? entry.call.fn : undefined;
  if (!res) problems.push('no result');
  else if (exp.ok === false) evaluateFailureV1(exp, tol, res, problems);
  else if (!res.ok) problems.push(`failed: ${res.code} ${res.message}${res.fallback ? ' (fallback)' : ''}`);
  else {
    evaluateSuccessV1(fn, exp.result || {}, tol, res.result, problems, warnings);
    if (fn === 'extractDocument' && entry.truth) evaluateOcrTruth(entry.truth, res.result, problems, warnings);
  }
  return { pass: problems.length === 0, problems, warnings };
}

// ─── Keyed schema (older contract) ────────────────────────────────────────────

function numberTolerance(path, key, tol) {
  if (has(tol, key) && typeof tol[key] === 'number') return tol[key];
  if (CONFIDENCE_KEY.test(key) || PROBABILITY_MAPS.some((m) => path.includes(`.${m}`))) return tol.confidence;
  return tol.number;
}

/** Subset comparison of `got` against `exp`; pushes readable problems. */
function compare(got, exp, path, tol, problems, kind) {
  const key = path.slice(path.lastIndexOf('.') + 1);
  if (exp === null || typeof exp !== 'object') {
    if (typeof exp === 'number') {
      const t = numberTolerance(path, key, tol);
      if (typeof got !== 'number' || Math.abs(got - exp) > t) problems.push(`${path}: ${short(got)} vs ${exp} (±${t})`);
    } else if (typeof exp === 'string' && key === 'text' && kind === 'ocr') {
      const cer = charErrorRate(got, exp);
      if (cer > tol.cer) problems.push(`${path}: CER ${(cer * 100).toFixed(1)}% > ${(tol.cer * 100).toFixed(1)}%`);
    } else if (got !== exp) {
      problems.push(`${path}: ${short(got)} vs ${short(exp)}`);
    }
    return;
  }
  if (Array.isArray(exp)) {
    if (!Array.isArray(got)) {
      problems.push(`${path}: not a list`);
      return;
    }
    const objects = exp.some((e) => e && typeof e === 'object');
    if (objects && tol.arrays !== 'exact') {
      // Top entry must match; lower-ranked entries near a threshold may differ.
      if (exp.length && !got.length) problems.push(`${path}: empty`);
      else if (exp.length) compare(got[0], exp[0], `${path}[0]`, tol, problems, kind);
      return;
    }
    if (got.length !== exp.length) {
      problems.push(`${path}: ${got.length} items vs ${exp.length}`);
      return;
    }
    exp.forEach((e, i) => compare(got[i], e, `${path}[${i}]`, tol, problems, kind));
    return;
  }
  if (!got || typeof got !== 'object') {
    problems.push(`${path}: missing`);
    return;
  }
  const exact = key === 'structured'; // OCR fields: exact, both ways
  if (exact) {
    const extra = Object.keys(got).filter((k) => !(k in exp));
    if (extra.length) problems.push(`${path}: unexpected ${extra.join(', ')}`);
  }
  for (const k of Object.keys(exp)) {
    if (!(k in got)) {
      problems.push(`${path}.${k}: missing`);
      continue;
    }
    compare(got[k], exp[k], `${path}.${k}`, exact ? { ...tol, confidence: 0, number: 1e-9 } : tol, problems, kind);
  }
}

/**
 * Judge one pipeline Result against a keyed expected entry (older contract).
 * Returns { pass, problems: string[] }.
 */
export function evaluateCase(fixture, expectedEntry, res) {
  const problems = [];
  const entry = expectedEntry || {};
  const expect = entry.expect || entry;
  const tol = { ...DEFAULT_TOLERANCE, ...(entry.tolerance || {}) };
  const wantsFailure = expect.ok === false || (expect.ok === undefined && typeof expect.code === 'string' && !expect.result);

  if (!res) problems.push('no result');
  else if (wantsFailure) {
    if (res.ok) problems.push(`expected ${expect.code || 'a rejection'}, got success`);
    else {
      if (expect.code && res.code !== expect.code) problems.push(`code ${res.code} vs ${expect.code}`);
      if (expect.message && res.message !== expect.message) problems.push(`message: ${short(res.message)}`);
      if (typeof expect.userError === 'boolean' && res.userError !== expect.userError) problems.push(`userError ${res.userError}`);
      if (expect.body) compare(res.body, expect.body, '$.body', tol, problems, fixture.kind);
    }
  } else if (!res.ok) {
    problems.push(`failed: ${res.code} ${res.message}${res.fallback ? ' (fallback)' : ''}`);
  } else {
    const fields = expect.result || Object.fromEntries(
      Object.entries(expect).filter(([k]) => !['ok', 'pipeline', 'engine', 'code', 'message'].includes(k)),
    );
    compare(res.result, fields, '$', tol, problems, fixture.kind);
  }
  return { pass: problems.length === 0, problems };
}

/** Which API call a keyed-schema fixture exercises. */
export function pipelineFor(fixture, expectedEntry) {
  const expect = (expectedEntry && (expectedEntry.expect || expectedEntry)) || {};
  const audio = /^audio\//i.test(fixture.mime || fixture.mimeType || '');
  switch (fixture.kind) {
    case 'breed': return 'breed';
    case 'eye': return 'eye';
    case 'emotion': return 'emotion';
    case 'ocr': return 'ocr';
    case 'gate':
      if (expect.pipeline) return expect.pipeline;
      // A rejection is checked through the endpoint that gates; otherwise the raw species gate.
      if (expect.ok === false || (typeof expect.code === 'string' && !expect.result)) return audio ? 'emotion' : 'breed';
      return audio ? 'audioSpecies' : 'species';
    default: return null;
  }
}

const PIPELINE_FN = {
  breed: 'detectBreed',
  eye: 'detectEyeDisease',
  emotion: 'detectEmotion',
  ocr: 'extractDocument',
  species: 'detectImageSpecies',
  audioSpecies: 'detectAudioSpecies',
};

// ─── Plan + runner ────────────────────────────────────────────────────────────

const fixtureKey = (fx) => fx.key || (fx.variant ? `${fx.id}.${fx.variant}` : fx.id);

/**
 * Normalise fixtures + expected.json into the list of runnable cases:
 *   { id, kind, species, fn, callSpecies, mime, fixture, evaluate(res) }
 * A case whose fixture is missing keeps `fixture: null` and fails when run.
 */
export function planCases(fixtures, expected) {
  const list = Array.isArray(fixtures) ? fixtures : [];
  if (expected && Array.isArray(expected.cases)) {
    const byKey = new Map(list.map((fx) => [fixtureKey(fx), fx]));
    return expected.cases.map((entry) => {
      const call = entry.call || {};
      const fixture = byKey.get(entry.fixture) || null;
      return {
        id: entry.id,
        kind: KIND_OF_FN[call.fn] || 'gate',
        species: call.species || null,
        fn: call.fn,
        callSpecies: call.species || undefined,
        mime: entry.mimeType || (fixture && (fixture.mimeType || fixture.mime)),
        fixture,
        missing: fixture ? null : `fixture ${entry.fixture} not bundled`,
        reference: referenceOf(entry),
        evaluate: (res) => evaluateCaseV1(entry, res),
        serverParity: (res, verdict) => serverParity(entry, res, verdict),
      };
    });
  }
  return list.map((fx) => {
    const entry = expected ? expected[fx.id] : undefined;
    const pipeline = pipelineFor(fx, entry);
    return {
      id: fx.id,
      kind: fx.kind,
      species: fx.species || null,
      fn: PIPELINE_FN[pipeline],
      callSpecies: fx.species || undefined,
      mime: fx.mime || fx.mimeType,
      fixture: fx,
      missing: entry ? null : 'no expected entry',
      evaluate: (res) => evaluateCase(fx, entry, res),
    };
  });
}

/** Invoke the public on-device API for one planned case. */
function callApi(api, c, uri) {
  switch (c.fn) {
    case 'detectBreed': return api.detectBreed(c.callSpecies, uri);
    case 'detectEyeDisease': return api.detectEyeDisease(c.callSpecies, uri);
    case 'detectEmotion': return api.detectEmotion(c.callSpecies, uri);
    case 'extractDocument': return api.extractDocument(uri, c.mime);
    case 'detectImageSpecies': return api.detectImageSpecies(uri);
    case 'detectAudioSpecies': return api.detectAudioSpecies(uri);
    default: throw new Error(`unknown call ${c.fn || c.kind}`);
  }
}

/**
 * Run every case sequentially.
 * @param fixtures   array from __fixtures__/index.js
 * @param expected   expected.json (either layout)
 * @param cases      optional pre-built planCases(fixtures, expected)
 * @param api        { detectBreed, detectEyeDisease, detectEmotion, extractDocument, detectImageSpecies, detectAudioSpecies }
 * @param resolveUri async (fixture) => file:// URI of fixture.asset (cached per fixture)
 * @param onUpdate   (index, caseResult) => void, called when a case starts and ends
 * @param log        console-like logger (adb logcat reads console.log)
 */
export async function runSelfTest({ fixtures, expected, cases, api, resolveUri, onUpdate, log }) {
  const plan = cases || planCases(fixtures, expected);
  const results = [];
  const uris = new Map();
  const clock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  for (let i = 0; i < plan.length; i++) {
    const c = plan[i];
    const base = { id: c.id, kind: c.kind, species: c.species };
    if (onUpdate) onUpdate(i, { ...base, status: 'running' });
    const t0 = clock();
    let res = null;
    let error = null;
    try {
      if (c.missing && !c.fixture) throw new Error(c.missing);
      let uri = uris.get(c.fixture);
      if (!uri) {
        uri = await resolveUri(c.fixture);
        uris.set(c.fixture, uri);
      }
      res = await callApi(api, c, uri);
    } catch (e) {
      error = (e && e.message) || String(e);
    }
    const ms = Math.round(clock() - t0);
    let verdict;
    if (error) verdict = { pass: false, problems: [error] };
    else if (c.missing) verdict = { pass: false, problems: [c.missing] };
    else verdict = c.evaluate(res);
    const server = !error && c.serverParity ? c.serverParity(res, verdict) : null;
    const caseResult = {
      ...base,
      reference: c.reference || undefined,
      server: server || undefined,
      status: verdict.pass ? 'pass' : 'fail',
      ms,
      problems: verdict.problems,
      warnings: verdict.warnings || [],
      code: res && !res.ok ? res.code : undefined,
      engine: res && res.ok ? res.engine : undefined,
      summary: describe(c.kind, res, error),
      timings: res && res.timings,
    };
    results.push(caseResult);
    if (log) {
      log(`ONDEVICE_CASE ${JSON.stringify({
        id: caseResult.id, kind: caseResult.kind, species: caseResult.species, pass: verdict.pass, ms,
        code: caseResult.code, summary: caseResult.summary, problems: verdict.problems,
        warnings: caseResult.warnings.length ? caseResult.warnings : undefined, timings: caseResult.timings,
        reference: caseResult.reference, server: server ? server.same : undefined,
      })}`);
    }
    if (onUpdate) onUpdate(i, caseResult);
  }
  const passed = results.filter((r) => r.status === 'pass').length;
  const compared = results.filter((r) => r.server);
  const serverSame = { same: compared.filter((r) => r.server.same).length, compared: compared.length };
  if (log) {
    log(`ONDEVICE_SELFTEST: ${passed}/${results.length}`);
    if (compared.length) log(`ONDEVICE_SERVER_PARITY: ${serverSame.same}/${serverSame.compared}`);
  }
  return { passed, total: results.length, results, serverSame };
}

/** Summary line for any outcome (never throws). */
function describe(kind, res, error) {
  if (!res) return error || 'no result';
  if (!res.ok) return `${res.code}: ${res.message}`;
  try {
    return summarize(kind, res.result);
  } catch {
    return short(res.result);
  }
}

/** One-line description of a successful payload, for the list and the log. */
export function summarize(kind, r) {
  if (!r) return '';
  const pct = (c) => (typeof c === 'number' ? ` ${(c * 100).toFixed(1)}%` : '');
  if (r.breed) return `${r.breed}${pct(r.confidence)}${r.is_mixed ? ` (${r.mixed_label})` : ''}`;
  if (r.disease) return `${r.disease}${pct(r.confidence)} · ${r.severity}`;
  if (r.emotion) return `${r.emotion}${pct(r.confidence)}`;
  if (r.structured) {
    const keys = Object.keys(r.structured);
    return `${keys.length} field(s): ${keys.slice(0, 5).join(', ')}${keys.length > 5 ? '…' : ''} · ${(r.page_sources || []).join('+')}`;
  }
  if (r.detected_species) return `species ${r.detected_species}${pct(r.detection_confidence ?? r.classifier_confidence)}`;
  return short(r);
}
