'use strict';
// (7) Real Metro bundles for Android (release mode), compiled to Hermes
// bytecode with the app's hermesc - the same steps as a release build, minus
// Gradle:
//   - src/ondevice/index.js: resolves the native module, expo-asset, the
//     .tflite assets via metro.config.js and the RandomForest JSON;
//   - src/screens/dev/OnDeviceSelfTestScreen.jsx (when __fixtures__ exist):
//     the UI kit plus every bundled fixture (jpg/png/wav/m4a/pdf) and expected.json.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { FRONTEND, SRC, Suite } = require('../lib/util');

const HERMESC = path.join(FRONTEND, 'node_modules', 'hermes-compiler', 'hermesc',
  process.platform === 'win32' ? 'win64-bin' : process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin',
  process.platform === 'win32' ? 'hermesc.exe' : 'hermesc');

const listFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [e.name]));

/** Metro export:embed of one entry; returns { ok, out, assets, log }. */
function metroBundle(tmp, entry, name, resetCache) {
  const out = path.join(tmp, `${name}.android.js`);
  const assets = path.join(tmp, `${name}-assets`);
  fs.mkdirSync(assets);
  const args = ['expo', 'export:embed', '--platform', 'android', '--entry-file', entry,
    '--bundle-output', out, '--assets-dest', assets, '--dev', 'false', '--minify', 'false'];
  if (resetCache) args.push('--reset-cache');
  const opts = { cwd: FRONTEND, encoding: 'utf8', timeout: 300000, env: { ...process.env, CI: '1' } };
  // npx is a .cmd shim on Windows, which needs a shell: pass one quoted command line.
  const r = process.platform === 'win32'
    ? spawnSync(['npx', ...args].map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)).join(' '), { ...opts, shell: true })
    : spawnSync('npx', args, opts);
  const ok = r.status === 0 && fs.existsSync(out);
  const log = `${r.stderr || ''}${r.stdout || ''}`.split('\n').filter(Boolean).slice(-8).join('\n');
  return { ok, out, assets, log };
}

/** hermesc -O; returns { ok, errors, hbc }. */
function hermesCompile(tmp, file, name) {
  const hbc = path.join(tmp, `${name}.hbc`);
  const h = spawnSync(HERMESC, ['-emit-binary', '-O', '-w', '-out', hbc, file], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const errors = `${h.stderr || ''}${h.stdout || ''}`.split('\n').filter((l) => /error:/.test(l));
  return { ok: h.status === 0, errors: errors.slice(0, 4).join('\n') || `exit ${h.status}`, hbc };
}

const mb = (file) => (fs.existsSync(file) ? (fs.statSync(file).size / 1e6).toFixed(2) : '?');

module.exports = async function bundleSuite() {
  const s = new Suite('bundle');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ondevice-bundle-'));
  const notes = [];
  try {
    // On-device layer.
    const lib = metroBundle(tmp, 'src/ondevice/index.js', 'ondevice', true);
    s.check('Metro bundles src/ondevice/index.js (android, release)', lib.ok, lib.ok ? '' : lib.log);
    if (!lib.ok) return s;
    const files = listFiles(lib.assets);
    for (const name of ['cat_dog_detection', 'pet_breed', 'cat_eyes_disease', 'dog_eyes_disease', 'yamnet', 'audio_head']) {
      s.check(`asset ${name}.tflite bundled`, files.some((f) => f.endsWith(`${name}.tflite`)), files.join(', '));
    }
    const h = hermesCompile(tmp, lib.out, 'ondevice');
    s.check('hermesc compiles the on-device bundle (-O)', h.ok, h.errors);
    notes.push(`on-device bundle ${mb(lib.out)} MB, bytecode ${mb(h.hbc)} MB`);

    // Self-test screen + fixtures.
    const fixturesDir = path.join(SRC, '__fixtures__');
    if (!fs.existsSync(path.join(fixturesDir, 'index.js')) || !fs.existsSync(path.join(fixturesDir, 'expected.json'))) {
      s.skip('self-test screen bundle', '__fixtures__ not generated yet');
      return s;
    }
    const scr = metroBundle(tmp, 'src/screens/dev/OnDeviceSelfTestScreen.jsx', 'selftest', false);
    s.check('Metro bundles OnDeviceSelfTestScreen.jsx (android, release)', scr.ok, scr.ok ? '' : scr.log);
    if (!scr.ok) return s;
    const indexSrc = fs.readFileSync(path.join(fixturesDir, 'index.js'), 'utf8');
    const required = [...indexSrc.matchAll(/require\(\s*['"]\.\/([^'"]+)['"]\s*\)/g)].map((m) => m[1])
      .filter((f) => !f.endsWith('.json'));
    // Metro flattens asset names: path segments joined with '_', non-alphanumerics dropped.
    const bundled = listFiles(scr.assets).map((f) => f.toLowerCase());
    const flat = (f) => `src_ondevice___fixtures___${f.toLowerCase().replace(/\.[^.]+$/, '').replace(/[^a-z0-9_]/g, '')}`;
    const missing = required.filter((f) => !bundled.some((b) => b.startsWith(flat(f))));
    s.check(`all ${required.length} fixture files bundled as assets`, missing.length === 0, missing.join(', '));
    const hs = hermesCompile(tmp, scr.out, 'selftest');
    s.check('hermesc compiles the self-test screen bundle (-O)', hs.ok, hs.errors);
    notes.push(`self-test screen bundle ${mb(scr.out)} MB`);
    return s;
  } finally {
    s.notes = notes.join('; ');
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
};
