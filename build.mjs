import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');

fs.mkdirSync(distDir, { recursive: true });

const result = await esbuild.build({
  entryPoints: [path.join(__dirname, 'src/app.ts')],
  bundle: true,
  format: 'iife',
  globalName: 'TimelineApp',
  platform: 'browser',
  target: ['chrome114', 'edge114'],
  outfile: path.join(distDir, 'app.js'),
  charset: 'utf8',
  sourcemap: false,
  minify: false,
  metafile: true,
});

const htmlSrc = path.join(__dirname, 'src/index.html');
if (fs.existsSync(htmlSrc)) {
  fs.copyFileSync(htmlSrc, path.join(distDir, 'index.html'));
}

for (const cssName of ['app.css', 'print.css']) {
  const cssSrc = path.join(__dirname, 'src/styles', cssName);
  if (fs.existsSync(cssSrc)) {
    fs.copyFileSync(cssSrc, path.join(distDir, cssName));
  }
}

const outBytes = fs.statSync(path.join(distDir, 'app.js')).size;
console.log(`Built dist/app.js (${(outBytes / 1024).toFixed(1)} KB)`);
