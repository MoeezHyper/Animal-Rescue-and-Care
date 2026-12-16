'use strict';
// (6) Dev self-test logic (src/ondevice/selfTest.js): comparison rules, the
// sequential runner and its adb log lines, plus a structural check of the
// bundled __fixtures__ (index.js + expected.json) when they exist.
const fs = require('fs');
const path = require('path');
const { FRONTEND, SRC, Suite, importSrc, readJson } = require('../lib/util');

const breedResult = {
  breed: 'Shiba', confidence: 0.6812, species: 'Dog', is_mixed: false, mixed_breeds: [], mixed_label: null,
  top_breeds: [{ breed: 'Shiba', confidence: 0.6812, species: 'Dog' }, { breed: 'Pug', confidence: 0.2, species: 'Dog' }],
  top_predictions: [{ breed: 'Shiba', confidence: 0.6812 }, { breed: 'Pug', confidence: 0.2 }],
};
const ok = (result) => ({ ok: true, result, engine: 'device', timings: { totalMs: 5 } });

module.exports = async function selftestSuite() {
  const s = new Suite('selftest');
  const T = await importSrc('selfTest.js');
  const fx = { id: 'x', kind: 'breed', species: 'dog' };

  let v = T.evaluateCase(fx, { expect: { breed: 'Shiba', confidence: 0.69 } }, ok(breedResult));
  s.check('subset match within ±0.02', v.pass, v.problems.join('; '));
  v = T.evaluateCase(fx, { expect: { breed: 'Shiba', confidence: 0.72 } }, ok(breedResult));
  s.check('confidence outside ±0.02 fails', !v.pass);
  v = T.evaluateCase(fx, { expect: { breed: 'Shiba', confidence: 0.72 }, tolerance: { confidence: 0.05 } }, ok(breedResult));
  s.check('per-case tolerance', v.pass, v.problems.join('; '));
  v = T.evaluateCase(fx, { expect: { breed: 'Pug' } }, ok(breedResult));
  s.check('label mismatch fails', !v.pass);
  v = T.evaluateCase(fx, { expect: { ok: true, result: { top_breeds: [{ breed: 'Shiba', confidence: 0.68 }, { breed: 'Beagle', confidence: 0.3 }] } } }, ok(breedResult));
  s.check('only the top list entry is strict by default', v.pass, v.problems.join('; '));
  v = T.evaluateCase(fx, { expect: { ok: false, code: 'IMAGE_MISMATCH' } },
    { ok: false, code: 'IMAGE_MISMATCH', message: 'm', userError: true, fallback: false });
  s.check('expected rejection matches', v.pass, v.problems.join('; '));
  v = T.evaluateCase(fx, { expect: { code: 'IMAGE_MISMATCH' } }, ok(breedResult));
  s.check('expected rejection but success fails', !v.pass);
  v = T.evaluateCase(fx, { expect: { breed: 'Shiba' } }, { ok: false, code: 'E_TIMEOUT', message: 't', fallback: true });
  s.check('fallback result fails a success case', !v.pass && /E_TIMEOUT/.test(v.problems[0]));

  const ocrFx = { id: 'o', kind: 'ocr', mime: 'image/png' };
  const ocrText = 'Happy Paws Veterinary Clinic\nPet Name: Bruno   Owner Name: Ayesha Khan\nSpecies: Dog';
  const ocrRes = ok({ text: ocrText, structured: { pet_name: 'Bruno', species: 'Dog' }, pages: 1, page_sources: ['ocr'], confidence: 0.9 });
  v = T.evaluateCase(ocrFx, { expect: { text: ocrText.replace('Ayesha', 'Ayesha!'), structured: { pet_name: 'Bruno', species: 'Dog' } } }, ocrRes);
  s.check('OCR text CER <= 2% passes', v.pass, v.problems.join('; '));
  v = T.evaluateCase(ocrFx, { expect: { text: 'Pet Name: Brutus\nSpecies: Cat' } }, ocrRes);
  s.check('OCR text CER > 2% fails', !v.pass);
  v = T.evaluateCase(ocrFx, { expect: { structured: { pet_name: 'Bruno' } } }, ocrRes);
  s.check('OCR structured is exact (extra field fails)', !v.pass);
  s.check('charErrorRate', T.charErrorRate('kitten', 'sitting') === 3 / 7 && T.charErrorRate('', '') === 0);

  s.check('pipelineFor gate rejection -> breed', T.pipelineFor({ kind: 'gate', mime: 'image/jpeg' }, { expect: { ok: false, code: 'IMAGE_MISMATCH' } }) === 'breed');
  s.check('pipelineFor audio gate -> emotion', T.pipelineFor({ kind: 'gate', mime: 'audio/wav' }, { expect: { code: 'AUDIO_MISMATCH' } }) === 'emotion');
  s.check('pipelineFor gate species', T.pipelineFor({ kind: 'gate', mime: 'image/jpeg' }, { expect: { detected_species: 'cat' } }) === 'species');
  s.check('pipelineFor explicit', T.pipelineFor({ kind: 'gate' }, { expect: { pipeline: 'eye', code: 'X' } }) === 'eye');

  // Runner + log lines.
  const logs = [];
  const updates = [];
  const out = await T.runSelfTest({
    fixtures: [fx, { id: 'y', kind: 'emotion', species: 'cat', mime: 'audio/wav' }, { id: 'z', kind: 'ocr', mime: 'application/pdf' }],
    expected: { x: { expect: { breed: 'Shiba' } }, y: { expect: { emotion: 'Happy' } } },
    api: {
      detectBreed: async (sp, uri) => (sp === 'dog' && uri === 'file:///x' ? ok(breedResult) : null),
      detectEmotion: async () => ok({ emotion: 'Angry', confidence: 0.5 }),
      extractDocument: async () => ok({ structured: {} }),
    },
    resolveUri: async (f) => `file:///${f.id}`,
    onUpdate: (i, r) => updates.push(`${i}:${r.status}`),
    log: (line) => logs.push(line),
  });
  s.check('runner counts', out.passed === 1 && out.total === 3, JSON.stringify(out.results.map((r) => r.status)));
  s.check('runner updates', updates.join() === '0:running,0:pass,1:running,1:fail,2:running,2:fail', updates.join());
  s.check('ONDEVICE_SELFTEST line', logs[logs.length - 1] === 'ONDEVICE_SELFTEST: 1/3', logs[logs.length - 1]);
  const caseLine = logs.find((l) => l.startsWith('ONDEVICE_CASE '));
  let parsed = null;
  try {
    parsed = JSON.parse(caseLine.slice('ONDEVICE_CASE '.length));
  } catch {
    parsed = null;
  }
  s.check('ONDEVICE_CASE lines are JSON', parsed && parsed.id === 'x' && parsed.pass === true, caseLine);

  // expected.json v1 (case list) evaluator, on synthetic cases.
  const v1Breed = {
    id: 'detectBreed:dog:x', fixture: 'x', call: { fn: 'detectBreed', species: 'dog' },
    expected: { ok: true, result: breedResult },
    tolerance: { exact: ['breed', 'species', 'is_mixed', 'mixed_breeds', 'mixed_label'], scoreAbs: 0.02, topBreedsMinConfidence: 0.25 },
  };
  const tweak = (fn) => {
    const r = JSON.parse(JSON.stringify(breedResult));
    fn(r);
    return ok(r);
  };
  s.check('v1 breed identical', T.evaluateCaseV1(v1Breed, ok(breedResult)).pass);
  s.check('v1 breed score within tol', T.evaluateCaseV1(v1Breed, tweak((r) => { r.confidence += 0.015; r.top_breeds[0].confidence += 0.015; })).pass);
  s.check('v1 breed score out of tol', !T.evaluateCaseV1(v1Breed, tweak((r) => { r.confidence += 0.03; })).pass);
  s.check('v1 breed label', !T.evaluateCaseV1(v1Breed, tweak((r) => { r.breed = 'Akita'; })).pass);
  s.check('v1 weak top entry optional', T.evaluateCaseV1(v1Breed, tweak((r) => { r.top_breeds.pop(); r.top_predictions.pop(); })).pass);
  s.check('v1 strong extra top entry', !T.evaluateCaseV1(v1Breed, tweak((r) => { r.top_breeds.push({ breed: 'Akita', confidence: 0.3, species: 'Dog' }); })).pass);
  s.check('v1 extra key', !T.evaluateCaseV1(v1Breed, tweak((r) => { r.extra = 1; })).pass);
  s.check('v1 fallback fails', !T.evaluateCaseV1(v1Breed, { ok: false, code: 'E_TIMEOUT', message: 't', fallback: true }).pass);
  const lowConf = {
    id: 'e', call: { fn: 'detectBreed', species: 'dog' },
    expected: {
      ok: false, code: 'LOW_CONFIDENCE', userError: true, status: 422,
      message: 'Breed detection confidence is too low (40.0%). Please upload a clearer photo of your pet.',
      body: { code: 'LOW_CONFIDENCE', confidence: 0.4005, details: null, error: 'low_confidence', message: '…' },
    },
    tolerance: { exact: ['code', 'message'], scoreAbs: 0.02 },
  };
  const lowRes = (conf, pct) => ({
    ok: false, code: 'LOW_CONFIDENCE', userError: true, fallback: false, status: 422,
    message: `Breed detection confidence is too low (${pct}%). Please upload a clearer photo of your pet.`,
    body: { code: 'LOW_CONFIDENCE', confidence: conf, details: null, error: 'low_confidence' },
  });
  s.check('v1 error exact', T.evaluateCaseV1(lowConf, lowRes(0.4005, '40.0')).pass);
  s.check('v1 error message number within tol', T.evaluateCaseV1(lowConf, lowRes(0.41, '41.0')).pass);
  s.check('v1 error number out of tol', !T.evaluateCaseV1(lowConf, lowRes(0.45, '45.0')).pass);
  s.check('v1 error wrong code', !T.evaluateCaseV1(lowConf, { ...lowRes(0.4005, '40.0'), code: 'NO_DETECTION' }).pass);
  // OCR: structuredExact fields fail, structuredInformational ones only warn.
  const ocrExp = {
    text: 'Pet Name: Bruno\nMedications: Amoxicillin 250 mg', confidence: 0.9, pages: 1, page_sources: ['ocr'], truncated_pages: false,
    structured: { pet_name: 'Bruno', medications: [{ name: 'Amoxicillin', dose: '250 mg' }] },
  };
  const v1Ocr = {
    id: 'o', call: { fn: 'extractDocument' }, expected: { ok: true, result: ocrExp },
    tolerance: { structuredExact: ['pet_name'], structuredInformational: ['medications', 'lab_results'], cerMax: 0.5, exact: ['pages'] },
  };
  const ocrTweak = (fn) => { const r = JSON.parse(JSON.stringify(ocrExp)); fn(r); return ok(r); };
  let vo = T.evaluateCaseV1(v1Ocr, ok(ocrExp));
  s.check('v1 OCR identical: pass, no warnings', vo.pass && vo.warnings.length === 0, vo.problems.join('; '));
  vo = T.evaluateCaseV1(v1Ocr, ocrTweak((r) => { r.structured.medications[0].dose = '25 mg'; r.structured.lab_results = { wbc: '7' }; }));
  s.check('v1 OCR informational diffs only warn', vo.pass && vo.warnings.length === 2, `${vo.problems} | ${vo.warnings}`);
  vo = T.evaluateCaseV1(v1Ocr, ocrTweak((r) => { r.structured.pet_name = 'Brun0'; }));
  s.check('v1 OCR exact field differs -> fail', !vo.pass);
  vo = T.evaluateCaseV1(v1Ocr, ocrTweak((r) => { r.structured.owner_name = 'Ayesha'; }));
  s.check('v1 OCR unlisted extra field -> fail', !vo.pass);

  const planned = T.planCases([{ key: 'x', id: 'x' }, { key: 'a.wav', id: 'a', variant: 'wav' }], {
    version: 1,
    cases: [{ ...v1Breed }, { id: 'detectEmotion:cat:a.wav', fixture: 'a.wav', call: { fn: 'detectEmotion', species: 'cat' }, expected: { ok: true, result: {} } },
      { id: 'missing', fixture: 'nope', call: { fn: 'detectBreed', species: null }, expected: { ok: true, result: {} } }],
  });
  s.check('planCases v1', planned.length === 3 && planned[0].kind === 'breed' && planned[1].kind === 'emotion'
    && planned[1].fixture && planned[1].fixture.key === 'a.wav' && planned[2].fixture === null && planned[2].callSpecies === undefined,
  JSON.stringify(planned.map((c) => [c.id, c.kind, c.fixture && c.fixture.key])));
  const calls = [];
  const out1 = await T.runSelfTest({
    cases: planned,
    api: {
      detectBreed: async (sp, uri) => { calls.push(`breed:${sp}:${uri}`); return ok(breedResult); },
      detectEmotion: async (sp, uri) => { calls.push(`emotion:${sp}:${uri}`); return ok({}); },
    },
    resolveUri: async (f) => `file:///${f.key}`,
  });
  s.check('v1 runner', out1.passed === 2 && out1.total === 3 && calls.join() === 'breed:dog:file:///x,emotion:cat:file:///a.wav',
    `${out1.passed}/${out1.total} ${calls.join()}`);

  // What each case is compared against + the server-parity column.
  {
    const srvCase = { ...v1Breed, reference: 'server' };
    const ocrCase = {
      id: 'extractDocument:any:doc', fixture: 'd', call: { fn: 'extractDocument', species: null },
      expected: { ok: true, result: { structured: { pet_name: 'Bruno', species: 'Dog' } } },
      expectedSource: [{ recording: 'r.json', engine: 'mlkit' }],
      server: { status: 200, body: { structured: { pet_name: 'Bruno', species: 'Dog', age: '4 years' } } },
      tolerance: {},
    };
    s.check('referenceOf: server / device-recording / device-reference',
      T.referenceOf(srvCase) === 'server' && T.referenceOf(ocrCase) === 'device-recording' && T.referenceOf(v1Breed) === 'device-reference');
    const text = T.describeReferences({ cases: [srvCase, srvCase, ocrCase] });
    s.check('describeReferences names both references', /2 image\/audio cases vs the server/.test(text)
      && /1 document case vs recorded on-device OCR/.test(text), text);
    let p = T.serverParity(srvCase, ok(breedResult));
    s.check('serverParity: server-referenced pass = same as server', p && p.same === true, JSON.stringify(p));
    p = T.serverParity(srvCase, ok({ ...breedResult, breed: 'Akita' }));
    s.check('serverParity: server-referenced fail = differs', p && p.same === false);
    p = T.serverParity(ocrCase, ok({ structured: { pet_name: 'Bruno', species: 'Dog' } }));
    s.check('serverParity: OCR counts structured fields equal to the server', p && !p.same && p.detail === 'server fields equal 2/3', JSON.stringify(p));
    p = T.serverParity({ ...ocrCase, server: { status: 400, body: { code: 'INVALID_INPUT' } }, tolerance: { acceptCodes: ['INVALID_INPUT', 'E_PDF_PASSWORD'] } },
      { ok: false, code: 'E_PDF_PASSWORD' });
    s.check('serverParity: OCR rejection accepted via acceptCodes', p && p.same === true, JSON.stringify(p));
    s.check('serverParity: no server data -> null', T.serverParity({ ...ocrCase, server: undefined }, ok({})) === null);
    const logs2 = [];
    const out2 = await T.runSelfTest({
      cases: T.planCases([{ key: 'x', id: 'x' }], { version: 1, cases: [srvCase] }),
      api: { detectBreed: async () => ok(breedResult) },
      resolveUri: async () => 'file:///x',
      log: (l) => logs2.push(l),
    });
    s.check('runner reports server parity', out2.serverSame && out2.serverSame.same === 1 && out2.serverSame.compared === 1
      && out2.results[0].server && out2.results[0].reference === 'server'
      && logs2.includes('ONDEVICE_SERVER_PARITY: 1/1'), JSON.stringify({ s: out2.serverSame, logs2 }));
  }

  // Bundled fixtures (written by ai-services/mobile_export/make_fixtures.py + make_expected.py).
  const dir = path.join(SRC, '__fixtures__');
  if (!fs.existsSync(path.join(dir, 'expected.json')) || !fs.existsSync(path.join(dir, 'index.js'))) {
    s.skip('__fixtures__ structure', 'src/ondevice/__fixtures__ not generated yet');
    return s;
  }
  const expected = readJson(path.join(dir, 'expected.json'));
  const indexSrc = fs.readFileSync(path.join(dir, 'index.js'), 'utf8');
  const keys = [...indexSrc.matchAll(/\bkey:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  const fixtures = keys.length
    ? keys.map((key) => ({ key }))
    : [...indexSrc.matchAll(/\bid:\s*['"]([^'"]+)['"]/g)].map((m) => ({ id: m[1] }));
  s.check('fixtures listed', fixtures.length > 0, 'no fixtures found in index.js');
  const requires = [...indexSrc.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
  for (const rel of requires) s.check(`fixture asset exists ${rel}`, fs.existsSync(path.join(dir, rel)));
  let bytes = 0;
  for (const rel of requires) if (fs.existsSync(path.join(dir, rel))) bytes += fs.statSync(path.join(dir, rel)).size;
  s.check('fixtures small (<= 3.5 MB)', bytes <= 3.5e6, `${(bytes / 1e6).toFixed(2)} MB`);

  if (!Array.isArray(expected.cases)) {
    // Older keyed layout.
    for (const f of fixtures) s.check(`expected.json has ${f.id}`, Object.prototype.hasOwnProperty.call(expected, f.id));
    s.notes = `${fixtures.length} bundled fixtures (keyed layout), ${(bytes / 1e6).toFixed(2)} MB`;
    return s;
  }

  const cases = T.planCases(fixtures, expected);
  s.check('every case has a bundled fixture', cases.every((c) => c.fixture), cases.filter((c) => !c.fixture).map((c) => c.id).join());
  s.check('every case calls a public API', cases.every((c) => ['detectBreed', 'detectEyeDisease', 'detectEmotion', 'extractDocument'].includes(c.fn)));
  s.check('case ids unique', new Set(cases.map((c) => c.id)).size === cases.length);
  const fns = new Set(cases.map((c) => c.fn));
  s.check('every feature covered', fns.size === 4, [...fns].join());
  // Image + audio expectations are the server's own responses (server parity test).
  const media = expected.cases.filter((c) => c.call.fn !== 'extractDocument');
  const notServer = media.filter((c) => T.referenceOf(c) !== 'server').map((c) => c.id);
  if (notServer.length === media.length) {
    s.skip('image/audio cases reference the server', 'expected.json predates server-referenced cases');
  } else {
    s.check('image/audio cases reference the server', notServer.length === 0, notServer.slice(0, 3).join());
    const mismatch = media.filter((c) => c.parity && c.parity.sameOutcome === false).map((c) => c.id);
    s.check('device reference has the server outcome for every image/audio case', mismatch.length === 0, mismatch.join());
  }

  // Each expected outcome, replayed as a device Result, must pass its own tolerance;
  // a wrong label / out-of-tolerance score must fail.
  let selfOk = 0;
  let mutantsCaught = 0;
  let mutants = 0;
  const selfFail = [];
  for (const entry of expected.cases) {
    const exp = entry.expected;
    const asRes = exp.ok
      ? ok(JSON.parse(JSON.stringify(exp.result)))
      : { ok: false, code: exp.code, message: exp.message, userError: exp.userError, fallback: false, status: exp.status, body: exp.body };
    if (T.evaluateCaseV1(entry, asRes).pass) selfOk++;
    else selfFail.push(`${entry.id}: ${T.evaluateCaseV1(entry, asRes).problems.join('; ')}`);
    if (exp.ok && entry.call.fn !== 'extractDocument') {
      const r = JSON.parse(JSON.stringify(exp.result));
      const label = { detectBreed: 'breed', detectEyeDisease: 'disease', detectEmotion: 'emotion' }[entry.call.fn];
      r[label] = `${r[label]}X`;
      mutants++;
      if (!T.evaluateCaseV1(entry, ok(r)).pass) mutantsCaught++;
      const r2 = JSON.parse(JSON.stringify(exp.result));
      r2.confidence += (entry.tolerance.scoreAbs || 0.02) + 0.005;
      mutants++;
      if (!T.evaluateCaseV1(entry, ok(r2)).pass) mutantsCaught++;
    } else if (exp.ok) {
      const r = JSON.parse(JSON.stringify(exp.result));
      const k = Object.keys(r.structured)[0];
      r.structured[k] = typeof r.structured[k] === 'string' ? `${r.structured[k]}X` : null;
      mutants++;
      if (!T.evaluateCaseV1(entry, ok(r)).pass) mutantsCaught++;
    } else {
      mutants++;
      if (!T.evaluateCaseV1(entry, { ...asRes, code: 'E_TIMEOUT', userError: false, fallback: true }).pass) mutantsCaught++;
    }
  }
  s.check('expected outcomes pass their own tolerance', selfOk === expected.cases.length, selfFail.slice(0, 3).join(' | '));
  s.check('mutated outcomes fail', mutantsCaught === mutants, `${mutantsCaught}/${mutants}`);

  // Ground-truth block: enforced fields fail, the others only warn.
  {
    const truthEntry = expected.cases.find((c) => c.truth && c.truth.enforce && c.truth.enforce.includes('pet_name'));
    if (truthEntry) {
      const good = JSON.parse(JSON.stringify(truthEntry.expected.result));
      s.check('truth: expected result satisfies its truth block', T.evaluateCaseV1(truthEntry, ok(good)).pass);
      const bad = JSON.parse(JSON.stringify(good));
      delete bad.structured.pet_name;
      const loose = { ...truthEntry, tolerance: { ...truthEntry.tolerance, structuredExact: [], structuredInformational: Object.keys(good.structured) } };
      const v = T.evaluateCaseV1(loose, ok(bad));
      s.check('truth: losing an enforced field fails even when the structured check is informational',
        !v.pass && v.problems.some((p) => p.startsWith('truth.pet_name')));
      const soft = { ...loose, truth: { ...truthEntry.truth, enforce: truthEntry.truth.enforce.filter((k) => k !== 'pet_name') } };
      const w = T.evaluateCaseV1(soft, ok(bad));
      s.check('truth: a known miss only warns', w.pass && w.warnings.some((x) => x.startsWith('truth.pet_name')));
      s.check('truthMatches rules', T.truthMatches('weight_kg', 28.5, 28.505) && !T.truthMatches('weight_kg', 28.5, 28.6)
        && T.truthMatches('vaccinations', ['Rabies', 'DHPP'], ['dhpp', 'Rabies.']) && T.truthMatches('diagnosis', 'A  b.', 'A b')
        && T.truthMatches('medications', [{ name: 'Amoxicillin', dosage: '250 mg' }], [{ name: 'amoxicillin', dosage: '250mg', frequency: 'x' }])
        && !T.truthMatches('medications', [{ name: 'Amoxicillin', dosage: '250 mg' }], [{ name: 'Amoxicillin', dosage: '25 mg' }]));
    }
  }

  // OCR end to end: the recorded ML Kit / PdfBox output that make_expected.py
  // parsed with app.py, fed through runDocument with a mocked native module.
  const recDir = path.join(FRONTEND, '..', 'ai-services', 'mobile_export', 'ocr_recordings');
  const ocrCases = expected.cases.filter((c) => c.call.fn === 'extractDocument');
  if (!fs.existsSync(recDir)) {
    s.skip('OCR replay', 'ai-services/mobile_export/ocr_recordings missing');
  } else {
    const { runDocument } = await importSrc('ocr/document.js');
    for (const entry of ocrCases) {
      const recs = (entry.expectedSource || []).map((src) => readJson(path.join(FRONTEND, '..', src.recording)));
      const textRec = recs.find((r) => Array.isArray(r.pages));
      const imageRecs = recs.filter((r) => Array.isArray(r.lines));
      let next = 0;
      const native = {
        recognizeText: async () => {
          const r = imageRecs[next++];
          if (!r) throw Object.assign(new Error('no recording'), { code: 'E_OCR' });
          // engineId: what recognizeText() reports as `engine` (document.js treats ML Kit lines specially).
          return { width: r.width, height: r.height, engine: r.engineId, lines: r.lines };
        },
        analyzePdf: async () => {
          if (/locked/.test(entry.file)) throw Object.assign(new Error('locked'), { code: 'E_PDF_PASSWORD' });
          if (textRec) return { pageCount: textRec.pages.length, truncated: false, pages: textRec.pages };
          return { pageCount: imageRecs.length, truncated: false, pages: imageRecs.map((_, i) => ({ source: 'image', imageUri: `file:///cache/p${i}.png` })) };
        },
      };
      const res = await runDocument({ native }, `file:///fixtures/${entry.file}`, entry.mimeType);
      const v = T.evaluateCaseV1(entry, res);
      s.check(`OCR replay ${entry.id}`, v.pass, v.problems.slice(0, 3).join('; ') || (res && res.code));
      if (res && res.ok && entry.expected.ok) {
        s.check(`OCR replay ${entry.id} identical`, JSON.stringify(res.result) === JSON.stringify(sortDeep(entry.expected.result)),
          'differs within tolerance only');
      }
    }
  }
  s.notes = `${fixtures.length} bundled fixtures, ${cases.length} cases, ${(bytes / 1e6).toFixed(2)} MB`;
  return s;
};

function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]));
  return v;
}
