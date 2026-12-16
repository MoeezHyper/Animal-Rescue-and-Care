'use strict';
// (5) Hermes compatibility.
//
// a) Every src/ondevice file and the dev self-test screen is transformed with
//    babel-preset-expo exactly as Metro does for an Android Hermes build and
//    compiled with the app's own hermesc (must succeed).
// b) Every regex the OCR parser builds at runtime (new RegExp) is compiled as a
//    literal, so Hermes' regex compiler checks the \p{..}, lookbehind and
//    named-group syntax ahead of time (Babel never sees those strings).
// c) Informational: syntax Hermes would not accept *without* Babel (e.g. async
//    arrows, classes) is listed as a note, not a failure.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { FRONTEND, SRC, Suite, importSrc } = require('../lib/util');

const HERMESC = path.join(FRONTEND, 'node_modules', 'hermes-compiler', 'hermesc',
  process.platform === 'win32' ? 'win64-bin' : process.platform === 'darwin' ? 'osx-bin' : 'linux64-bin',
  process.platform === 'win32' ? 'hermesc.exe' : 'hermesc');

const METRO_CALLER = {
  name: 'metro', bundler: 'metro', platform: 'android', engine: 'hermes', isDev: false, supportsStaticESM: false,
};

const APP_FILES = [
  'src/api/index.js',
  'src/api/axiosClient.js',
  'src/hooks/useOnDeviceAi.js',
  'src/services/scanQueue.js',
  'src/services/scanSync.js',
  'src/context/AuthContext.js',
  'src/components/PendingSyncBanner.jsx',
  'src/screens/ai/aiUi.jsx',
  'src/screens/ai/aiHelpers.js',
  'src/screens/ai/BreedDetectionScreen.jsx',
  'src/screens/ai/EyeDiseaseDetectionScreen.jsx',
  'src/screens/ai/EmotionDetectionBaseScreen.jsx',
  'src/screens/OCRMedicalRecordsScreen.jsx',
  'src/screens/MedicalRecordDetailScreen.jsx',
  'src/screens/AllPredictionsScreen.jsx',
  'src/screens/PetDetailScreen.jsx',
  'src/screens/PetHealthDashboardScreen.jsx',
  'src/screens/ProfileScreen.jsx',
  'App.js',
  'src/services/appUpdateCore.js',
  'src/services/appUpdate.js',
  'src/services/serverAddress.js',
  'src/hooks/useAppUpdate.js',
  'src/hooks/useServerAddress.js',
  'src/components/UpdateBanner.jsx',
  'src/components/UpdateSheet.jsx',
  'src/components/AppUpdateHost.jsx',
  'src/components/ServerAddressSheet.jsx',
  'modules/app-updater/src/AppUpdaterModule.ts',
];

function listFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__fixtures__') continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(p, out);
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(p);
  }
  return out;
}

/** hermesc a file; returns null on success, else the first error lines. */
function compile(file, outDir) {
  const out = path.join(outDir, `${path.basename(file)}.hbc`);
  const r = spawnSync(HERMESC, ['-emit-binary', '-out', out, file], { encoding: 'utf8' });
  if (r.status === 0) return null;
  const text = `${r.stderr || ''}${r.stdout || ''}`;
  const errors = text.split('\n').filter((l) => /error:/.test(l));
  return (errors.length ? errors : text.split('\n')).slice(0, 4).join('\n').trim() || `exit ${r.status}`;
}

module.exports = async function hermesSuite() {
  const s = new Suite('hermes');
  if (!fs.existsSync(HERMESC)) {
    s.check('hermesc present', false, HERMESC);
    return s;
  }
  let babel;
  try {
    babel = require(require.resolve('@babel/core', { paths: [FRONTEND] }));
  } catch (e) {
    s.check('@babel/core available', false, e.message);
    return s;
  }
  const preset = require.resolve('babel-preset-expo', { paths: [FRONTEND] });
  const cjs = require.resolve('@babel/plugin-transform-modules-commonjs', { paths: [FRONTEND] });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ondevice-hermes-'));

  const screen = path.join(FRONTEND, 'src', 'screens', 'dev', 'OnDeviceSelfTestScreen.jsx');
  const files = listFiles(SRC);
  if (fs.existsSync(screen)) files.push(screen);
  else s.skip('self-test screen', 'not found');
  // App files that use the on-device layer / the background save queue.
  for (const rel of APP_FILES) {
    const f = path.join(FRONTEND, rel);
    if (fs.existsSync(f)) files.push(f);
    else s.check(`app file present ${rel}`, false);
  }

  const strictNotes = [];
  for (const file of files) {
    const rel = path.relative(FRONTEND, file);
    const base = rel.replace(/[\\/]/g, '__');
    try {
      const code = babel.transformFileSync(file, {
        cwd: FRONTEND, filename: file, babelrc: false, configFile: false, presets: [preset], caller: METRO_CALLER,
      }).code;
      const target = path.join(tmp, `${base}.metro.js`);
      fs.writeFileSync(target, code);
      const err = compile(target, tmp);
      s.check(`hermesc (Metro transform) ${rel}`, !err, err);
    } catch (e) {
      s.check(`babel ${rel}`, false, e.message.split('\n')[0]);
      continue;
    }
    if (/\.js$/.test(file) && file.startsWith(SRC)) {
      const code = babel.transformFileSync(file, { babelrc: false, configFile: false, plugins: [cjs] }).code;
      const target = path.join(tmp, `${base}.raw.js`);
      fs.writeFileSync(target, code);
      const err = compile(target, tmp);
      if (err) strictNotes.push(`${rel}: ${err.split('\n')[0].replace(/^.*error: /, '')}`);
    }
  }

  // Runtime-built regexes -> literals (escape only the '/' not already escaped).
  const P = await importSrc('ocr/parse.js');
  const asLiteralBody = (body) => {
    let out = '';
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '\\') {
        out += body[i] + (body[i + 1] || '');
        i++;
        continue;
      }
      out += body[i] === '/' ? '\\/' : body[i];
    }
    return out;
  };
  const lines = P.REGEX_SOURCES.map(([body, flags], i) => `var r${i} = /${asLiteralBody(body)}/${flags};`);
  const regexFile = path.join(tmp, 'regex_literals.js');
  fs.writeFileSync(regexFile, lines.join('\n'));
  const err = compile(regexFile, tmp);
  s.check(`hermesc ${P.REGEX_SOURCES.length} parser regexes as literals`, !err, err);

  s.notes = `hermesc ${path.basename(path.dirname(HERMESC))}; ${files.length} files`
    + (strictNotes.length ? `\n  needs Babel (fine under Metro): ${strictNotes.join('; ')}` : '');
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  return s;
};
