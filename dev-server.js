// Yerel geliştirme sunucusu: npm run dev  ->  http://127.0.0.1:5173
//   - uygulama dosyalarını depo kökünden sunar
//   - vendor/* yollarını node_modules'tan sunar (önce: npm ci)
//   - /api/* isteklerini yerel veri servisine iletir (server/app.py, varsayılan http://127.0.0.1:8080/klip/api/)
// Veri servisini yerelde başlatmak (yalnızca geliştirme; kimlik doğrulaması yoktur):
//   KLIP_DB=data/klip.db python server/app.py ice-aktar <dışa-aktarım.json>
//   KLIP_DB=data/klip.db KLIP_LISTEN=127.0.0.1:8080 KLIP_DEV_EMAIL=gelistirici@yerel python server/app.py sun
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VENDOR } from './scripts/vendor.mjs';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)));
const nodeModules = join(root, 'node_modules');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 5173);
const apiBase = (process.env.KLIP_API_URL || 'http://127.0.0.1:8080/klip/api/').replace(/\/?$/, '/');

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
};
const blocked = new Set(['node_modules', 'server', 'scripts', 'data', 'dist', '.git']);
// Same policy as tb.sezerc.com (nginx), so CSP problems show up locally too.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; " +
  "font-src 'self'; connect-src 'self' blob:; media-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; " +
  "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function send(res, statusCode, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
  res.end(body);
}

async function proxyApi(req, res, path) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  try {
    const headers = { accept: 'application/json' };
    for (const h of ['content-type', 'x-klip', 'if-none-match']) if (req.headers[h]) headers[h] = req.headers[h];
    const response = await fetch(apiBase + path, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
      signal: AbortSignal.timeout(15000)
    });
    const body = Buffer.from(await response.arrayBuffer());
    res.writeHead(response.status, {
      'Content-Type': response.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(body);
  } catch (error) {
    send(res, 502, JSON.stringify({
      error: `Yerel veri servisine ulaşılamadı (${apiBase}). server/app.py çalışıyor mu?`,
      detail: error instanceof Error ? error.message : String(error)
    }), 'application/json; charset=utf-8');
  }
}

function resolveFile(pathname) {
  for (const [served, from] of Object.entries(VENDOR)) {
    if (pathname === '/' + served) return join(nodeModules, from);
    if (pathname.startsWith('/' + served + '/')) return join(nodeModules, from, pathname.slice(served.length + 2));
  }
  const first = pathname.split('/')[1] || '';
  if (blocked.has(first) || pathname.endsWith('dev-server.js')) return null;
  return join(root, pathname === '/' ? '/index.html' : pathname);
}

function serveStatic(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  let filePath = resolveFile(decodeURIComponent(url.pathname));
  if (filePath) filePath = normalize(filePath);
  if (!filePath || !(filePath === root || filePath.startsWith(root + sep))) {
    send(res, 404, 'Not found');
    return;
  }
  try {
    if (!statSync(filePath).isFile()) throw new Error('not a file');
  } catch {
    send(res, 404, 'Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': mimeTypes[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff'
  });
  createReadStream(filePath).pipe(res);
}

createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    proxyApi(req, res, url.pathname.slice('/api/'.length) + url.search);
    return;
  }
  serveStatic(req, res);
}).listen(port, host, () => {
  console.log(`Klip Info yerel sunucu: http://${host}:${port}`);
  console.log(`Veri servisi: ${apiBase}`);
});
