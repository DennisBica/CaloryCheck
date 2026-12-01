import fs from 'node:fs';
import path from 'node:path';

const REQUIRED_MARKERS = [
  'installOpfsSAHPoolVfs',
  'addEventListener',
  '/wasm/sqlite3.wasm',
  '/wasm/fts-ranker.wasm',
];

const root = process.cwd();
const chunksDir = path.join(root, '.next', 'static', 'chunks');
const prebundledWorkerPath = path.join(root, 'public', 'wasm', 'catalog-worker.js');
const ftsRankerWasmPath = path.join(root, 'public', 'wasm', 'fts-ranker.wasm');

function collectTurbopackWorkerChunks() {
  if (!fs.existsSync(chunksDir)) {
    return null;
  }

  const chunkFiles = fs.readdirSync(chunksDir).filter((f) => f.endsWith('.js'));
  const workerChunkPaths = new Set();

  // Turbopack emits: .f("static/chunks/turbopack-worker-XXXX.js",["static/chunks/A.js","static/chunks/B.js",...])
  const pattern = /"static\/chunks\/turbopack-worker-[^"]+\.js"\s*,\s*(\[[^\]]+\])/g;

  for (const file of chunkFiles) {
    const content = fs.readFileSync(path.join(chunksDir, file), 'utf8');
    let match;
    while ((match = pattern.exec(content)) !== null) {
      try {
        const list = JSON.parse(match[1]);
        if (Array.isArray(list)) {
          for (const rel of list) {
            if (typeof rel === 'string' && rel.endsWith('.js')) {
              const abs = path.join(root, '.next', rel);
              if (fs.existsSync(abs)) {
                workerChunkPaths.add(abs);
              }
            }
          }
        }
      } catch {
        // Ignore non-JSON matches
      }
    }
  }

  if (workerChunkPaths.size === 0) {
    return null;
  }

  return Array.from(workerChunkPaths);
}

function main() {
  let inspectedFiles = [];

  if (fs.existsSync(prebundledWorkerPath)) {
    inspectedFiles = [prebundledWorkerPath];
  } else {
    const turbopackChunks = collectTurbopackWorkerChunks();
    if (turbopackChunks && turbopackChunks.length > 0) {
      inspectedFiles = turbopackChunks;
    } else {
      console.error(
        '[verify-catalog-worker-build] FAIL: Could not locate compiled catalog worker chunks in public/wasm/catalog-worker.js or .next/static/chunks/.'
      );
      process.exit(1);
    }
  }

  let combined = '';
  let totalBytes = 0;
  for (const filePath of inspectedFiles) {
    const text = fs.readFileSync(filePath, 'utf8');
    combined += `\n${text}`;
    totalBytes += Buffer.byteLength(text, 'utf8');
  }

  const missing = REQUIRED_MARKERS.filter((marker) => !combined.includes(marker));
  if (missing.length > 0) {
    console.error(
      `[verify-catalog-worker-build] FAIL: Worker bundle is missing required runtime markers: ${missing.join(', ')}`
    );
    console.error(
      `Inspected files (${totalBytes} bytes): ${inspectedFiles.map((f) => path.relative(root, f)).join(', ')}`
    );
    process.exit(1);
  }

  if (!fs.existsSync(ftsRankerWasmPath) || fs.statSync(ftsRankerWasmPath).size === 0) {
    console.error(
      '[verify-catalog-worker-build] FAIL: Missing or empty Rust-WASM ranker binary at public/wasm/fts-ranker.wasm.'
    );
    process.exit(1);
  }

  console.log(
    `[verify-catalog-worker-build] PASS: Verified ${inspectedFiles.length} worker file(s) (${totalBytes} bytes) containing ${REQUIRED_MARKERS.join(', ')} + fts-ranker.wasm (${fs.statSync(ftsRankerWasmPath).size} bytes)`
  );
  console.log(
    `  Files: ${inspectedFiles.map((f) => path.relative(root, f)).join(', ')}`
  );
}

main();
