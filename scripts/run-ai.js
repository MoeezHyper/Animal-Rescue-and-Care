#!/usr/bin/env node
// Starts the Flask AI service using the venv created by scripts/setup.js.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const AI_DIR = path.resolve(__dirname, '..', 'ai-services');
const venvPython = process.platform === 'win32'
  ? path.join(AI_DIR, 'venv', 'Scripts', 'python.exe')
  : path.join(AI_DIR, 'venv', 'bin', 'python');

if (!fs.existsSync(venvPython)) {
  console.error('ai-services/venv not found. Run "npm run setup:ai" first.');
  process.exit(1);
}

spawn(venvPython, ['app.py'], { cwd: AI_DIR, stdio: 'inherit' })
  .on('exit', (code) => process.exit(code ?? 0));
