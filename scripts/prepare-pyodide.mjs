import { mkdir, copyFile } from 'node:fs/promises';
const files = ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
await mkdir('public/pyodide', { recursive: true });
await Promise.all(files.map(file => copyFile(`node_modules/pyodide/${file}`, `public/pyodide/${file}`)));
