// Builds the server version of Klip Info into <out> (default dist/): app files + vendor libraries.
// Used by the tb.sezerc.com image (npm ci && node scripts/build.mjs /out/klip) and locally (npm run build).
// Fails if a page still loads anything from another origin (the server's CSP only allows 'self').
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VENDOR } from './vendor.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] || join(root, 'dist'));
const nm = join(root, 'node_modules');
const ALLOWED = new Set(['.html', '.js', '.css', '.ico', '.png', '.svg', '.jpg', '.webp', '.woff2']);
const SKIP = new Set(['node_modules', 'dist', 'scripts', 'server', 'data', 'dev-server.js']);

function fail(msg) { console.error(`build: ${msg}`); process.exit(1); }
if (out === root) fail('cikti klasoru depo kokunun kendisi olamaz');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const pages = [];
(function copyTree(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { copyTree(p); continue; }
    if (!ALLOWED.has(extname(name).toLowerCase())) continue;
    const dest = join(out, relative(root, p));
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(p, dest);
    if (name.endsWith('.html')) pages.push(dest);
  }
})(root);

for (const [served, from] of Object.entries(VENDOR)) {
  const src = join(nm, from);
  if (!existsSync(src)) fail(`${from} yok; once "npm ci" calistirin`);
  cpSync(src, join(out, served), { recursive: true });
}

for (const page of pages) {
  const html = readFileSync(page, 'utf8');
  const external = html.match(/<(?:script|link)\b[^>]*\b(?:src|href)="(?:https?:)?\/\/[^"]+"/i);
  if (external) fail(`${relative(out, page)}: dis kaynak yuklenemez (${external[0]}); scripts/vendor.mjs'e ekleyin`);
  if (/<script(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(html)) fail(`${relative(out, page)}: satir ici <script> CSP'de calismaz`);
  if (/\son[a-z]+\s*=\s*["']/i.test(html)) fail(`${relative(out, page)}: satir ici olay ozniteligi (onclick vb.) CSP'de calismaz`);
}
console.log(`build: ${pages.length} sayfa, ${Object.keys(VENDOR).length} kutuphane -> ${out}`);
