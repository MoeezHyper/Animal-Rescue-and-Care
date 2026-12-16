'use strict';
// (3) Emotion pipeline parity and (4) numeric parity of the preprocessing.
//
// fixtures/audio.json.gz holds 16 kHz clips plus, for each app.py run
// (/predict/emotion/<cat|dog> with the real or a pinned species gate), the
// YAMNet windows the server embedded (fingerprint + embedding), the species
// head's input/output and the final JSON outcome. The mocked native module
// answers runModel() from those recordings, after checking that the JS side
// asked for the same window; everything else (windowing, means, gate, RF,
// payload) is the real src/ondevice code.
const fs = require('fs');
const path = require('path');
const { ASSETS, Suite, diff, f32, findModelFile, importSrc, maxAbsDiff, readJson, readJsonGz } = require('../lib/util');

const PREPROCESS_TOL = 1e-5;
// The RandomForest JSON dump stores leaf distributions rounded to 6 decimals,
// so probabilities can differ from sklearn by a few 1e-7 (then rounded to 6 dp).
const PROBA_TOL = 2.5e-6;

function fingerprint(win) {
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < win.length; i++) {
    sum += win[i];
    sq += win[i] * win[i];
  }
  return [sum, sq, [0, 1000, 7800, 15599].map((i) => win[i])];
}

function sameWindow(fp, rec) {
  const [sum, sq, samples] = fp;
  const [rsum, rsq, rsamples] = rec;
  if (Math.abs(sum - rsum) > 1e-3 + 1e-5 * Math.abs(rsum)) return false;
  if (Math.abs(sq - rsq) > 1e-3 + 1e-5 * Math.abs(rsq)) return false;
  return samples.every((v, i) => Math.abs(v - rsamples[i]) <= 1e-5);
}

function loadForests(s, R) {
  const forests = {};
  for (const pet of ['cat', 'dog']) {
    const file = findModelFile(`${pet}_emotion_rf.json`, `rf/${pet}_rf.json`);
    if (!file) return null;
    forests[pet] = R.compileForest(readJson(file));
    if (!file.startsWith(ASSETS)) s.skip(`${pet} forest from assets`, `using ${file}`);
  }
  return forests;
}

module.exports = async function audioSuite() {
  const s = new Suite('audio');
  const fx = readJsonGz(path.join(__dirname, '..', 'fixtures', 'audio.json.gz'));
  const A = await importSrc('audio.js');
  const R = await importSrc('rf.js');
  const { predictProba } = R;
  const { runEmotion, runAudioSpecies } = await importSrc('pipelines.js');
  const { createModelMeta } = await importSrc('modelMeta.js');

  // ── (4) numeric parity of trim / pre-emphasis / RMS vs librosa + numpy ──
  for (const [id, clip] of Object.entries(fx.clips)) {
    const w = f32(clip.waveform);
    const trim = A.trimSilence(w, 30);
    s.check(`trim ${id}`, trim[0] === clip.trim[0] && trim[1] === clip.trim[1], `${trim} != ${clip.trim}`);
    let d = maxAbsDiff(A.rmsNormalize(w), f32(clip.rms));
    s.check(`rms-normalise ${id}`, d <= PREPROCESS_TOL, `max diff ${d}`);
    d = maxAbsDiff(A.preprocessCat(w), f32(clip.cat));
    s.check(`cat preprocess ${id}`, d <= PREPROCESS_TOL, `max diff ${d}`);
    if (clip.dog) {
      d = maxAbsDiff(A.preprocessDog(w), f32(clip.dog));
      s.check(`dog trim+pre-emphasis+rms ${id}`, d <= PREPROCESS_TOL, `max diff ${d}`);
    }
  }
  // Window layout = YAMNet's own padding (15600 window, 7680 hop).
  s.check('yamnet windows', A.yamnetWindows(new Float32Array(100)).length === 1
    && A.yamnetWindows(new Float32Array(15600)).length === 1
    && A.yamnetWindows(new Float32Array(15601)).length === 2
    && A.yamnetWindows(new Float32Array(48000)).length === 6);

  // ── RandomForest evaluator vs sklearn.predict_proba ──
  const forests = loadForests(s, R);
  if (!forests) {
    s.skip('RandomForest + emotion pipeline', 'no *_emotion_rf.json in assets/models (set ONDEVICE_SCRATCH to use the export folder)');
    s.check('RandomForest dumps available', false, 'assets/models/{cat,dog}_emotion_rf.json missing');
    return s;
  }
  for (const pet of ['cat', 'dog']) {
    const ref = fx.rf[pet];
    s.check(`${pet} forest classes`, forests[pet].classes.map(String).join() === ref.classes.join(),
      `${forests[pet].classes} != ${ref.classes}`);
    const X = f32(ref.X);
    let worst = 0;
    let argmaxSame = true;
    for (let i = 0; i < ref.proba.length; i++) {
      const p = predictProba(forests[pet], X.subarray(i * 1024, (i + 1) * 1024));
      worst = Math.max(worst, maxAbsDiff(p, ref.proba[i]));
      const am = (a) => a.indexOf(Math.max(...a));
      if (am(p) !== am(ref.proba[i])) argmaxSame = false;
    }
    s.check(`${pet} forest predict_proba (${ref.proba.length} vectors)`, worst <= 1e-5 && argmaxSame, `max diff ${worst}`);
  }

  // ── (3) full emotion pipeline vs app.py ──
  const metaPath = path.join(ASSETS, 'models.json');
  const meta = createModelMeta(fs.existsSync(metaPath) ? readJson(metaPath) : null);
  for (const [id, clip] of Object.entries(fx.clips)) {
    const waveform = f32(clip.waveform);
    for (const [runId, run] of Object.entries(clip.runs)) {
      const [, pet] = runId.split(':');
      let yamCalls = 0;
      let headCalls = 0;
      const problems = [];
      const native = {
        loadModel: async (uri) => uri,
        // Return number[] here (the bridge may do that) - the JS must cope.
        decodeAudio: async (uri, opts) => {
          if (opts.sampleRate !== 16000 || opts.maxSeconds !== 30) problems.push(`decode opts ${JSON.stringify(opts)}`);
          return Array.from(waveform);
        },
        runModel: async (handle, input, shape) => {
          if (handle === 'yamnet') {
            yamCalls++;
            if (shape.join() !== '15600' || input.length !== 15600) problems.push(`yamnet shape ${shape}`);
            const fp = fingerprint(input);
            const rec = run.yamnet.find((r) => sameWindow(fp, r.fp));
            if (!rec) {
              problems.push(`window #${yamCalls} not among the server's windows`);
              return { outputs: [{ data: new Float32Array(521), shape: [1, 521] }, { data: new Float32Array(1024), shape: [1, 1024] }] };
            }
            // Real model output order: scores [1,521] first, embeddings [1,1024] second.
            return { outputs: [{ data: new Float32Array(521), shape: [1, 521] }, { data: f32(rec.emb), shape: [1, 1024] }] };
          }
          if (handle === 'audio_head') {
            const rec = run.head[headCalls++];
            if (!rec) {
              problems.push('unexpected head call');
              return { outputs: [{ data: [0, 0, 1], shape: [1, 3] }] };
            }
            const dd = maxAbsDiff(input, f32(rec.input));
            if (dd > 1e-5) problems.push(`head input differs by ${dd}`);
            return { outputs: [{ data: rec.probs, shape: [1, 3] }] };
          }
          throw Object.assign(new Error(`unknown handle ${handle}`), { code: 'E_MODEL' });
        },
      };
      const deps = { native, getHandle: async (k) => k, getForest: (p) => forests[p], meta };
      const res = await runEmotion(deps, pet, 'file:///clip.m4a');
      const exp = run.expected;
      let d = null;
      if (exp.ok) {
        if (!res.ok) d = `expected success, got ${res.code}: ${res.message}`;
        else d = diff(res.result, exp.result, PROBA_TOL);
      } else if (res.ok) d = `expected ${exp.body.code}, got ${res.result.emotion}`;
      else if (!res.userError || res.status !== exp.status) d = `got ${res.code} (${res.status}, userError=${res.userError}) ${res.message}`;
      else d = diff(res.body, exp.body, 0);
      if (!d && yamCalls !== run.yamnet.length) d = `YAMNet windows ${yamCalls} != ${run.yamnet.length}`;
      if (!d && headCalls !== run.head.length) d = `head calls ${headCalls} != ${run.head.length}`;
      if (!d && problems.length) d = problems.join('; ');
      s.check(`emotion ${id} ${runId}`, !d, d);
    }
  }

  // RandomForest class mapping follows app.py's branches exactly.
  {
    const { emotionFromProbabilities } = await importSrc('audio.js');
    let e = emotionFromProbabilities('cat', [0, 1, 2, 3, 4], [0.1, 0.2, 0.3, 0.15, 0.25], 16000);
    s.check('int classes index the label table', e.emotion === 'Distressed' && e.all_emotions.Happy === 0.25);
    e = emotionFromProbabilities('dog', ['angry', ' Calm ', 'Distressed', 'Neutral'], [0.1, 0.6, 0.2, 0.1], 32000);
    s.check('string classes match by name', e.emotion === 'Calm' && e.audio_duration_seconds === 2);
    // Python: a str class '1' is looked up by name (no match) -> raw class names are used.
    e = emotionFromProbabilities('cat', ['0', '1'], [0.3, 0.7], 16000);
    s.check('numeric strings are names, as in Python', e.emotion === '1' && Object.keys(e.all_emotions).join() === '0,1',
      JSON.stringify(e));
  }

  // Audio species gate on its own + decode failure mapping.
  {
    const clip = fx.clips.meow || Object.values(fx.clips)[0];
    const run = clip.runs['real:cat'];
    const native = {
      decodeAudio: async () => f32(clip.waveform),
      runModel: async (h, input) => (h === 'yamnet'
        ? { outputs: [{ data: new Float32Array(521), shape: [1, 521] }, { data: f32((run.yamnet.find((r) => sameWindow(fingerprint(input), r.fp)) || run.yamnet[0]).emb), shape: [1, 1024] }] }
        : { outputs: [{ data: run.head[0].probs, shape: [1, 3] }] }),
    };
    const res = await runAudioSpecies({ native, getHandle: async (k) => k, getForest: (p) => forests[p], meta }, 'file:///a.ogg');
    const probs = run.head[0].probs;
    s.check('runAudioSpecies', res.ok && res.result.classifier_confidence === Math.max(...probs));
    const bad = { native: { decodeAudio: async () => { throw Object.assign(new Error('no codec'), { code: 'E_AUDIO_DECODE' }); } }, getHandle: async (k) => k, getForest: () => null, meta };
    const r = await runEmotion(bad, 'cat', 'file:///a.webm');
    s.check('audio decode error -> fallback', !r.ok && r.fallback && r.code === 'E_AUDIO_DECODE');
    const empty = { native: { decodeAudio: async () => [] }, getHandle: async (k) => k, getForest: () => null, meta };
    const r2 = await runEmotion(empty, 'dog', 'file:///a.wav');
    s.check('empty audio -> server message', !r2.ok && r2.userError && r2.status === 400
      && r2.message === 'Audio file is empty or unreadable.');
  }
  return s;
};
