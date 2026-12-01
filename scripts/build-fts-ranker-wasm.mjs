import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const manifestPath = path.join(root, 'tools', 'fts-ranker', 'Cargo.toml');
const builtWasm = path.join(
  root,
  'tools',
  'fts-ranker',
  'target',
  'wasm32-unknown-unknown',
  'release',
  'fts_ranker.wasm'
);
const targetWasm = path.join(root, 'public', 'wasm', 'fts-ranker.wasm');

execFileSync(
  'cargo',
  [
    'build',
    '--release',
    '--target',
    'wasm32-unknown-unknown',
    '--manifest-path',
    manifestPath,
  ],
  { stdio: 'inherit', cwd: root }
);

fs.mkdirSync(path.dirname(targetWasm), { recursive: true });
fs.copyFileSync(builtWasm, targetWasm);
const size = fs.statSync(targetWasm).size;
console.log(`[build-fts-ranker-wasm] Built public/wasm/fts-ranker.wasm (${size} bytes)`);
