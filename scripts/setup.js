#!/usr/bin/env node
/**
 * One-shot installer for the whole project.
 * Runs automatically after `npm install` in the repo root, or manually with `npm run setup`.
 *
 *   backend/   -> npm install
 *   frontend/  -> npm install
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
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

const main = () => {
  const only = process.argv[2]; // optional: backend | frontend

  try {
    if (!only || only === 'backend') installNode('backend');
    if (!only || only === 'frontend') installNode('frontend');

    console.log('\n\x1b[32m✔ Setup finished.\x1b[0m');
    console.log(`
Next steps:
  1. Fill in backend/.env and frontend/.env
  2. Start everything at once:
       npm start
     or each part in its own terminal:
       npm run backend     # Express API  (port 5000)
       npm run frontend    # Expo app
`);
  } catch (err) {
    console.error(`\n\x1b[31m✖ ${err.message}\x1b[0m`);
    process.exit(1);
  }
};

main();
