import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve('node_modules/stockfish/src');
const outDir = path.resolve('public/stockfish');

fs.mkdirSync(outDir, { recursive: true });

const files = fs.readdirSync(srcDir);
const jsFile = files.find((f) => /^stockfish-.*lite-single-.*\.js$/.test(f));
const wasmFile = files.find((f) => /^stockfish-.*lite-single-.*\.wasm$/.test(f));

if (!jsFile || !wasmFile) {
  console.error('Could not find lite-single stockfish files in', srcDir);
  process.exit(1);
}

// Remove any leftover hashed .wasm copies so only stockfish.wasm is shipped.
for (const existing of fs.readdirSync(outDir)) {
  if (/^stockfish-.*\.wasm$/.test(existing)) {
    fs.rmSync(path.join(outDir, existing), { force: true });
  }
}

const jsContent = fs.readFileSync(path.join(srcDir, jsFile), 'utf8');
fs.writeFileSync(path.join(outDir, 'stockfish.js'), jsContent, 'utf8');
fs.copyFileSync(path.join(srcDir, wasmFile), path.join(outDir, 'stockfish.wasm'));

console.log(`Copied Stockfish lite-single: ${jsFile} -> stockfish.js, ${wasmFile} -> stockfish.wasm`);
