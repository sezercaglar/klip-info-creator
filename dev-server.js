import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const root = resolve(__dirname);
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 5173);
const apiUrl = process.env.API_URL || 'https://divine-river-2cc3.szercglar.workers.dev/';
const apiOrigin = process.env.API_ORIGIN || `http://localhost:${port}`;

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function send(res, statusCode, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

async function proxyApi(res) {
  try {
    const response = await fetch(apiUrl, {
      headers: {
        accept: 'application/json',
        origin: apiOrigin
      }
    });
    const body = await response.arrayBuffer();

    res.writeHead(response.status, {
      'Content-Type': response.headers.get('content-type') || 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(Buffer.from(body));
  } catch (error) {
    send(res, 502, JSON.stringify({
      error: 'API proxy failed',
      message: error instanceof Error ? error.message : String(error)
    }), 'application/json; charset=utf-8');
  }
}

function serveStatic(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const requestedPath = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const filePath = normalize(join(root, requestedPath));

  if (!filePath.startsWith(root)) {
    send(res, 403, 'Forbidden');
    return;
  }

  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      send(res, 404, 'Not found');
      return;
    }
  } catch {
    send(res, 404, 'Not found');
    return;
  }

  res.writeHead(200, {
    'Content-Type': mimeTypes[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-store'
  });
  createReadStream(filePath).pipe(res);
}

createServer((req, res) => {
  if (req.url?.startsWith('/api/data')) {
    proxyApi(res);
    return;
  }

  serveStatic(req, res);
}).listen(port, host, () => {
  console.log(`Klip Info Creator local server: http://${host}:${port}`);
  console.log(`API proxy: http://${host}:${port}/api/data`);
});
