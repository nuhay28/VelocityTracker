#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();

function resolvePythonBin() {
  const candidates = [
    join(root, '.venv', 'Scripts', 'python.exe'),
    join(root, '.venv', 'bin', 'python'),
    'python3',
    'python',
  ];
  for (const cand of candidates) {
    if (!cand.includes('\\') && !cand.includes('/')) return cand;
    if (existsSync(cand)) return cand;
  }
  return 'python';
}

const pyBin = resolvePythonBin();
const mlHost = process.env.ML_HOST || '127.0.0.1';
const mlPort = process.env.ML_PORT || '8001';
const apiEntry = existsSync(join(root, 'dist', 'main.js')) ? ['dist/main.js'] : null;

console.log(`[start-all] Starting FastAPI ML sidecar (${mlHost}:${mlPort}) via ${pyBin}`);
const mlProc = spawn(
  pyBin,
  ['-m', 'uvicorn', 'backend.ml.eta_predictor:app', '--host', mlHost, '--port', mlPort],
  { cwd: root, stdio: 'inherit', env: process.env },
);

console.log(
  `[start-all] Starting NestJS API (${apiEntry ? 'node dist/main.js' : 'npm run start:dev'})`,
);
const apiProc = apiEntry
  ? spawn('node', apiEntry, { cwd: root, stdio: 'inherit', env: process.env })
  : spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'start:dev'], {
      cwd: root,
      stdio: 'inherit',
      env: process.env,
    });

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[start-all] Received ${signal} — shutting down services cleanly...`);
  try {
    apiProc.kill('SIGTERM');
  } catch {}
  try {
    mlProc.kill('SIGTERM');
  } catch {}
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

mlProc.on('exit', (code) => {
  if (!shuttingDown) {
    console.warn(`[start-all] ML sidecar exited (${code ?? 'null'}); API continues in TS fallback mode.`);
  }
});

apiProc.on('exit', (code) => {
  if (!shuttingDown) {
    console.error(`[start-all] API exited (${code ?? 1}); stopping ML sidecar.`);
    shuttingDown = true;
    try {
      mlProc.kill('SIGTERM');
    } catch {}
    process.exit(code ?? 1);
  }
});
