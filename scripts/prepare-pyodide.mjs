import { createHash } from 'node:crypto';
import { mkdir, copyFile, readFile, rename, writeFile } from 'node:fs/promises';

const directory = 'public/pyodide';
const files = ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const lock = JSON.parse(await readFile('node_modules/pyodide/pyodide-lock.json', 'utf8'));
const pyodideVersion = JSON.parse(await readFile('node_modules/pyodide/package.json', 'utf8')).version;
await mkdir(directory, { recursive: true });
await Promise.all(files.map(file => copyFile(`node_modules/pyodide/${file}`, `${directory}/${file}`)));

// The npm runtime excludes scientific wheels. Pin and verify the exact builds in
// its lockfile, and keep them locally so the application also works offline.
await Promise.all(['numpy', 'scipy', 'openblas'].map(async name => {
  const { file_name: filename, sha256 } = lock.packages[name];
  const target = `${directory}/${filename}`;
  const valid = bytes => createHash('sha256').update(bytes).digest('hex') === sha256;
  try { if (valid(await readFile(target))) return; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const url = `https://cdn.jsdelivr.net/pyodide/v${pyodideVersion}/full/${filename}`;
  console.log(`Downloading ${name} for Pyodide ${pyodideVersion}...`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error(`SHA-256 verification failed for ${filename}`);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, bytes);
  await rename(temporary, target);
}));
