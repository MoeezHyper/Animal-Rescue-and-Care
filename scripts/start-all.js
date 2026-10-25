#!/usr/bin/env node
/**
 * Starts backend, AI service and Expo frontend together: `npm start`.
 * Backend/AI logs are prefixed; Expo keeps the terminal (QR code + key shortcuts).
 * Ctrl+C stops everything.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';
const children = [];

// Expo sets FORCE_COLOR; an inherited NO_COLOR makes every Metro worker print a warning.
delete process.env.NO_COLOR;

const COLORS = { backend: '\x1b[35m', ai: '\x1b[33m' };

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

// ── Frontend (foreground, interactive) ───────────────────────────────────────
const expo = spawn('npm start', { cwd: path.join(ROOT, 'frontend'), stdio: 'inherit', shell: true });
children.push(expo);
expo.on('exit', shutdown);
