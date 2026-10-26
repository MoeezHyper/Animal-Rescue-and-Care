#!/usr/bin/env node
/**
 * Starts backend, AI service and Expo frontend together: `npm start`.
 * Also boots the Android emulator if none is running and opens the app on it
 * (skip with NO_EMULATOR=1, pick an emulator with AVD=<name>).
 * Backend/AI logs are prefixed; Expo keeps the terminal (QR code + key shortcuts).
 * Ctrl+C stops the services; the emulator stays open.
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';
const children = [];

// Expo sets FORCE_COLOR; an inherited NO_COLOR makes every Metro worker print a warning.
delete process.env.NO_COLOR;

const COLORS = { backend: '\x1b[35m', ai: '\x1b[33m', emulator: '\x1b[36m' };
const log = (name, message) => console.log(`${COLORS[name]}[${name}]\x1b[0m ${message}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const prefixLines = (name, stream, out) => {
  let buffer = '';
  stream.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) out.write(`${COLORS[name]}[${name}]\x1b[0m ${line}\n`);
  });
};

// Background service with prefixed output. Its exit doesn't stop the others.
const startService = (name, command, cwd) => {
  // Commands are fixed strings (no user input), so running them through a shell is safe.
  const child = spawn(command, { cwd, shell: true });
  prefixLines(name, child.stdout, process.stdout);
  prefixLines(name, child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!shuttingDown) console.log(`${COLORS[name]}[${name}]\x1b[0m exited with code ${code}`);
  });
  children.push(child);
};

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.exitCode !== null) continue;
    // On Windows, kill the whole process tree (npm -> node/python).
    if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(0), 500);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// ── Backend ───────────────────────────────────────────────────────────────────
startService('backend', 'npm run dev', path.join(ROOT, 'backend'));

// ── AI service (only if the venv exists) ──────────────────────────────────────
const venvPython = isWin
  ? path.join(ROOT, 'ai-services', 'venv', 'Scripts', 'python.exe')
  : path.join(ROOT, 'ai-services', 'venv', 'bin', 'python');
if (fs.existsSync(venvPython)) {
  startService('ai', `"${venvPython}" app.py`, path.join(ROOT, 'ai-services'));
} else {
  console.log(`${COLORS.ai}[ai]\x1b[0m skipped — ai-services/venv not found. Run "npm run setup:ai" first.`);
}

// ── Android emulator ──────────────────────────────────────────────────────────
const ISLAMABAD = '33.6844,73.0479'; // latitude,longitude
const sdkDir = [
  process.env.ANDROID_HOME,
  process.env.ANDROID_SDK_ROOT,
  isWin ? path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk') : path.join(os.homedir(), 'Android', 'Sdk'),
].find((dir) => dir && fs.existsSync(dir));
const exe = (name) => (isWin ? `${name}.exe` : name);
const adbPath = sdkDir && path.join(sdkDir, 'platform-tools', exe('adb'));
const emulatorPath = sdkDir && path.join(sdkDir, 'emulator', exe('emulator'));

const adb = (...args) => spawnSync(adbPath, args, { encoding: 'utf8' }).stdout || '';
const hasDevice = () => adb('devices').split(/\r?\n/).slice(1).some((line) => /\tdevice$/.test(line.trim()));

// The emulator's `geo fix` doesn't reach apps on recent images, so feed a mock
// location through Android's test providers and keep it fresh (apps asking for
// a current fix get one immediately). Emulator only — never on a real phone.
const LOCATION_PROVIDERS = ['gps', 'network'];
const startMockLocation = () => {
  if (!/^emulator-/m.test(adb('devices'))) return;
  adb('shell', 'appops', 'set', 'com.android.shell', 'android:mock_location', 'allow');
  for (const p of LOCATION_PROVIDERS) {
    adb('shell', 'cmd', 'location', 'providers', 'add-test-provider', p);
    adb('shell', 'cmd', 'location', 'providers', 'set-test-provider-enabled', p, 'true');
  }
  const push = () => {
    for (const p of LOCATION_PROVIDERS) {
      spawn(adbPath, ['shell', 'cmd', 'location', 'providers', 'set-test-provider-location', p,
        '--location', ISLAMABAD, '--accuracy', '10'], { stdio: 'ignore' });
    }
  };
  push();
  setInterval(push, 2000).unref();
};

// Boots the first emulator if no device is connected and waits for it.
// Returns true when a device is ready for Expo to open the app on.
const ensureEmulator = async () => {
  if (process.env.NO_EMULATOR || !adbPath || !fs.existsSync(adbPath)) return false;

  if (!hasDevice()) {
    const avd = process.env.AVD || (spawnSync(emulatorPath, ['-list-avds'], { encoding: 'utf8' }).stdout || '')
      .split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    if (!avd) {
      log('emulator', 'no emulator found — create one in Android Studio (Device Manager)');
      return false;
    }
    log('emulator', `starting ${avd}…`);
    // Detached so the emulator keeps running after Ctrl+C.
    spawn(emulatorPath, ['-avd', avd], { detached: true, stdio: 'ignore' }).unref();
  }

  for (let i = 0; i < 60; i += 1) { // up to ~3 minutes
    if (hasDevice() && adb('shell', 'getprop', 'sys.boot_completed').trim() === '1') {
      startMockLocation();
      log('emulator', 'ready (location: Islamabad)');
      return true;
    }
    await sleep(3000);
  }
  log('emulator', 'still booting — press "a" in Expo once it is ready');
  return false;
};

// ── Frontend (foreground, interactive) ───────────────────────────────────────
(async () => {
  const deviceReady = await ensureEmulator();
  if (shuttingDown) return;
  // `--android` makes Expo open the app on the running emulator by itself.
  const expo = spawn(deviceReady ? 'npm start -- --android' : 'npm start', {
    cwd: path.join(ROOT, 'frontend'), stdio: 'inherit', shell: true,
  });
  children.push(expo);
  expo.on('exit', shutdown);
})();
