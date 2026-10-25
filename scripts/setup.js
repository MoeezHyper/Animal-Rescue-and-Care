#!/usr/bin/env node
/**
 * One-shot installer for the whole project.
 * Runs automatically after `npm install` in the repo root, or manually with `npm run setup`.
 *
 *   backend/      -> npm install
 *   frontend/     -> npm install
 *   ai-services/  -> Python venv + pip install -r requirements.txt
 *
 * Skip the (large) AI install with:  SKIP_AI=1 npm install
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const AI_DIR = path.join(ROOT, 'ai-services');
const VENV_DIR = path.join(AI_DIR, 'venv');
const isWin = process.platform === 'win32';

const step = (msg) => console.log(`\n\x1b[36m▶ ${msg}\x1b[0m`);
const warn = (msg) => console.warn(`\x1b[33m⚠ ${msg}\x1b[0m`);

const run = (cmd, args, cwd) => {
  // npm is a .cmd shim on Windows and needs a shell; real executables don't.
  const result = isWin && cmd === 'npm'
    ? spawnSync([cmd, ...args].join(' '), { cwd, stdio: 'inherit', shell: true })
    : spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`"${cmd} ${args.join(' ')}" failed in ${path.relative(ROOT, cwd) || '.'}`);
  }
};

// Copy .env.example -> .env so the developer only has to fill in values.
const ensureEnv = (dir) => {
  const example = path.join(dir, '.env.example');
  const env = path.join(dir, '.env');
  if (fs.existsSync(example) && !fs.existsSync(env)) {
    fs.copyFileSync(example, env);
    warn(`Created ${path.relative(ROOT, env)} from .env.example — fill in the real values.`);
  }
};

const installNode = (name) => {
  const dir = path.join(ROOT, name);
  step(`Installing ${name} dependencies`);
  run('npm', ['install'], dir);
  ensureEnv(dir);
};

// TensorFlow 2.16 only supports Python 3.9 – 3.12.
const findPython = () => {
  const candidates = isWin
    ? [['py', '-3.11'], ['py', '-3.12'], ['py', '-3.10'], ['python'], ['py', '-3']]
    : [['python3.11'], ['python3.12'], ['python3.10'], ['python3'], ['python']];

  for (const [cmd, ...args] of candidates) {
    const r = spawnSync(cmd, [...args, '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], {
      encoding: 'utf8',
    });
    if (r.status !== 0) continue;
    const [major, minor] = r.stdout.trim().split('.').map(Number);
    if (major === 3 && minor >= 9 && minor <= 12) return { cmd, args, version: r.stdout.trim() };
  }
  return null;
};

const installAI = () => {
  step('Setting up ai-services (Python)');
  const python = findPython();
  if (!python) {
    warn('No Python 3.9–3.12 found (TensorFlow 2.16 needs one). Skipping ai-services.');
    warn('Install Python 3.11, then run: npm run setup:ai');
    return false;
  }
  console.log(`Using Python ${python.version}`);

  if (!fs.existsSync(VENV_DIR)) {
    run(python.cmd, [...python.args, '-m', 'venv', 'venv'], AI_DIR);
  }
  const venvPython = isWin
    ? path.join(VENV_DIR, 'Scripts', 'python.exe')
    : path.join(VENV_DIR, 'bin', 'python');

  run(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], AI_DIR);
  run(venvPython, ['-m', 'pip', 'install', '-r', 'requirements.txt'], AI_DIR);
  ensureEnv(AI_DIR);
  return true;
};

const main = () => {
  const only = process.argv[2]; // optional: backend | frontend | ai
  const skipAI = ['1', 'true'].includes(String(process.env.SKIP_AI).toLowerCase());

  try {
    if (!only || only === 'backend') installNode('backend');
    if (!only || only === 'frontend') installNode('frontend');

    let aiOk = true;
    if (only === 'ai' || (!only && !skipAI)) aiOk = installAI();
    else if (!only) warn('SKIP_AI set — skipped ai-services.');

    console.log('\n\x1b[32m✔ Setup finished.\x1b[0m');
    console.log(`
Next steps:
  1. Fill in backend/.env and frontend/.env
  2. Start everything at once:
       npm start
     or each part in its own terminal:
       npm run backend     # Express API  (port 5000)
       npm run ai          # Flask AI     (port 5001)${aiOk ? '' : '  <- needs Python set up first'}
       npm run frontend    # Expo app
`);
  } catch (err) {
    console.error(`\n\x1b[31m✖ ${err.message}\x1b[0m`);
    process.exit(1);
  }
};

if (require.main === module) main();
else module.exports = { findPython };
