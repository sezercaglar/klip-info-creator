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

function getResponsePreview(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function isJsonLike(text, contentType) {
  const trimmed = String(text || '').trim();
  return contentType.toLowerCase().includes('application/json') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[');
}

async function proxyApi(res) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(apiUrl, {
      headers: {
        accept: 'application/json',
        origin: apiOrigin
      },
      signal: controller.signal
    });
    const contentType = response.headers.get('content-type') || '';
    const body = await response.text();

    if (!response.ok) {
      send(res, response.status, JSON.stringify({
        error: 'API request failed',
        status: response.status,
        message: getResponsePreview(body)
      }), 'application/json; charset=utf-8');
      return;
    }

    if (!isJsonLike(body, contentType)) {
      send(res, 502, JSON.stringify({
        error: 'API returned non-JSON response',
        contentType: contentType || 'unknown',
        message: getResponsePreview(body)
      }), 'application/json; charset=utf-8');
      return;
    }

    res.writeHead(response.status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(body);
  } catch (error) {
    send(res, 502, JSON.stringify({
      error: 'API proxy failed',
      message: error instanceof Error ? error.message : String(error)
    }), 'application/json; charset=utf-8');
  } finally {
    clearTimeout(timeout);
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
