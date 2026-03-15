import { mkdir, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const src = resolve(root, 'src/main.js');
const distDir = resolve(root, 'dist');
const dist = resolve(distDir, 'main.js');

await mkdir(distDir, { recursive: true });
await copyFile(src, dist);

console.log(`[web] build complete: ${dist}`);
