import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const tplPath = path.join(root, 'src', 'template.html');
const entryPath = path.join(root, 'src', 'app.ts');
const outPath = path.resolve(root, '..', 'server', 'dashboard.html');

const res = await build({
  entryPoints: [entryPath],
  bundle: true,
  format: 'iife',
  minify: true,
  write: false,
  target: ['es2020'],
});

const js = res.outputFiles[0].text;
const tpl = fs.readFileSync(tplPath, 'utf8');
const html = tpl.replace('<!-- INLINE_SCRIPT -->', () => `<script>${js}</script>`);
fs.writeFileSync(outPath, html, 'utf8');
console.log(`Built ${outPath} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
