import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const outfile = path.resolve(process.cwd(), 'public', 'wasm', 'catalog-worker.js');
fs.mkdirSync(path.dirname(outfile), { recursive: true });

await build({
  entryPoints: [path.resolve(process.cwd(), 'src', 'lib', 'foods', 'catalog-worker.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'inline',
});

const size = fs.statSync(outfile).size;
console.log(`[bundle-catalog-worker] Built public/wasm/catalog-worker.js (${size} bytes)`);
