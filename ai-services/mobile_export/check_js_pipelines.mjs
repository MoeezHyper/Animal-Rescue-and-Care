// Node half of check_js_pipelines.py: runs every expected.json case through the
// app's JS pipelines with a mocked native module and judges it with the dev
// self-test's evaluateCaseV1. Usage (normally via the .py):
//   node check_js_pipelines.mjs <frontend dir> <mobile_export dir> <inputs.json>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// src/ondevice is ESM in a package without "type": "module": silence Node's notice.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w && w.code !== 'MODULE_TYPELESS_PACKAGE_JSON') console.warn(`${w.name}: ${w.message}`);
});

const [frontendDir, exportDir, inputsPath] = process.argv.slice(2);
const src = (rel) => import(pathToFileURL(path.join(frontendDir, 'src', 'ondevice', rel)).href);
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const { runBreed, runEmotion, runEyeDisease } = await src('pipelines.js');
const { runDocument } = await src('ocr/document.js');
const { createModelMeta } = await src('modelMeta.js');
const { compileForest } = await src('rf.js');
const { evaluateCaseV1 } = await src('selfTest.js');

const assets = path.join(frontendDir, 'assets', 'models');
const expected = readJson(path.join(frontendDir, 'src', 'ondevice', '__fixtures__', 'expected.json'));
const meta = createModelMeta(readJson(path.join(assets, 'models.json')));
const forests = {
  cat: compileForest(readJson(path.join(assets, 'cat_emotion_rf.json'))),
  dog: compileForest(readJson(path.join(assets, 'dog_emotion_rf.json'))),
};
const inputs = readJson(inputsPath);
const recording = (name) => readJson(path.join(exportDir, 'ocr_recordings', name));

const f32 = (b64) => {
  const buf = Buffer.from(b64, 'base64');
  return new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4).slice();
};
const nativeError = (code, message) => Object.assign(new Error(message), { code });

// What recognizeText / analyzePdf return on the phone for each document fixture.
const SCANNED_PAGE_URI = 'mock://vet-report-scanned/page-1.png';
const DOCUMENTS = {
  'vet-report-bruno.png': { image: recording('vet-report-bruno.mlkit.json') },
  'vet-report-phone-photo.jpg': { image: recording('vet-report-phone-photo.mlkit.json') },
  'vet-report-phone-exif6.jpg': { image: recording('vet-report-phone-exif6.mlkit.json') },
  'vet-report-scanned.pdf': {
    pdf: { pageCount: 1, truncated: false, pages: [{ source: 'image', imageUri: SCANNED_PAGE_URI }] },
  },
  'vet-report-textlayer.pdf': {
    pdf: {
      pageCount: 1,
      truncated: false,
      pages: recording('vet-report-textlayer.pdfbox.json').pages.map((p) => ({ source: 'text', lines: p.lines })),
    },
  },
  'vet-report-locked.pdf': { pdfError: 'E_PDF_PASSWORD' },
};
const scannedPage = recording('vet-report-scanned.p1.mlkit.json');

function imageNative() {
  return {
    async runImageModel(handle, uri, { size, auto, stride }) {
      const entry = inputs.images[uri] && inputs.images[uri][handle];
      if (!entry) throw nativeError('E_MODEL', `no reference output for ${uri} / ${handle}`);
      if (entry.shape.length !== 3 || size !== meta.inputSize(handle)) {
        throw nativeError('E_MODEL', `unexpected size ${size} for ${handle}`);
      }
      // The reference ran the rect letterbox: the JS must ask for it (auto, stride 32).
      if ((entry.letterbox === 'rect') !== (auto === true) || (auto && stride !== meta.stride(handle))) {
        throw nativeError('E_MODEL', `unexpected letterbox options auto=${auto} stride=${stride} for ${handle}`);
      }
      return { ...entry, output: f32(entry.output) };
    },
    async recognizeText(uri) {
      if (uri === SCANNED_PAGE_URI) return scannedPage;
      const doc = DOCUMENTS[uri];
      if (!doc || !doc.image) throw nativeError('E_OCR', `no recording for ${uri}`);
      return doc.image;
    },
    async analyzePdf(uri) {
      const doc = DOCUMENTS[uri];
      if (!doc) throw nativeError('E_PDF_CORRUPT', `no recording for ${uri}`);
      if (doc.pdfError) throw nativeError(doc.pdfError, 'PDF rejected');
      return doc.pdf;
    },
  };
}

/** Replays the recorded runModel calls in order; tracks the largest input difference. */
function audioNative(dump, state) {
  return {
    async decodeAudio() {
      return f32(dump.waveform);
    },
    async runModel(handle, input, shape) {
      const call = dump.calls[state.next++];
      if (!call || call.model !== handle) {
        state.issues.push(`call ${state.next}: ${handle} instead of ${call ? call.model : 'nothing'}`);
        throw nativeError('E_MODEL', 'unexpected runModel call');
      }
      const want = f32(call.input);
      const got = Float32Array.from(input);
      if (want.length !== got.length) state.issues.push(`call ${state.next}: ${got.length} values, want ${want.length}`);
      for (let i = 0; i < want.length; i++) state.maxInputDiff = Math.max(state.maxInputDiff, Math.abs(want[i] - got[i]));
      return { outputs: [{ data: f32(call.output), shape: call.shape }] };
    },
  };
}

const MAX_INPUT_DIFF = 1e-4;
const CAPABILITIES = ['rectLetterbox', 'multiShapeModels', 'unloadModel'];
let pass = 0;
let fail = 0;
for (const c of expected.cases) {
  const { fn, species } = c.call;
  const issues = [];
  let res;
  if (fn === 'detectEmotion') {
    const dump = inputs.audio[c.id];
    const state = { next: 0, issues, maxInputDiff: 0 };
    const deps = { native: audioNative(dump, state), getHandle: async (k) => k, getForest: (p) => forests[p], meta };
    res = await runEmotion(deps, species, c.file);
    if (state.next !== dump.calls.length) issues.push(`${state.next}/${dump.calls.length} model calls made`);
    if (state.maxInputDiff > MAX_INPUT_DIFF) issues.push(`model input differs by ${state.maxInputDiff}`);
  } else {
    const deps = { native: imageNative(), getHandle: async (k) => k, getForest: (p) => forests[p], meta, capabilities: CAPABILITIES };
    if (fn === 'detectBreed') res = await runBreed(deps, species, c.file);
    else if (fn === 'detectEyeDisease') res = await runEyeDisease(deps, species, c.file);
    else if (fn === 'extractDocument') res = await runDocument(deps, c.file, c.mimeType);
    else issues.push(`unknown fn ${fn}`);
  }
  const verdict = res ? evaluateCaseV1(c, res) : { pass: false, problems: [] };
  const ok = verdict.pass && issues.length === 0;
  if (ok) pass++;
  else fail++;
  const notes = ok ? (verdict.warnings || []).map((w) => `warn ${w}`) : [...issues, ...verdict.problems];
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.id}${notes.length ? `  ${notes.join('; ').slice(0, 400)}` : ''}`);
}
console.log(`JS_PIPELINES_VS_EXPECTED: ${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
