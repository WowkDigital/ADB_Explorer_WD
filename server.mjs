import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  ADB,
  DB_PATH,
  DEFAULT_DEST,
  HOST,
  PORT,
  PUBLIC_INDEX,
  THUMB_CACHE_DIR,
  THUMB_WORKERS,
} from './src/config.mjs';
import {
  APP_SECURITY_HEADERS,
  CSRF_TOKEN,
  HttpError,
  resolveSafeStaticAsset,
  verifyRequestSecurity,
} from './src/security.mjs';
import { handleApiRoute, sendJson } from './src/routes.mjs';

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function serveIndexHtml(res) {
  const rawHtml = fs.readFileSync(PUBLIC_INDEX, 'utf8');
  const html = rawHtml.replace('{{CSRF_TOKEN}}', CSRF_TOKEN);
  res.writeHead(200, {
    ...APP_SECURITY_HEADERS,
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

function serveStaticFile(res, pathname) {
  const assetPath = resolveSafeStaticAsset(pathname);
  if (!assetPath || !fs.existsSync(assetPath)) return false;
  const stat = fs.statSync(assetPath);
  if (!stat.isFile()) return false;

  if (assetPath === path.resolve(PUBLIC_INDEX)) {
    serveIndexHtml(res);
    return true;
  }

  const ext = path.extname(assetPath).toLowerCase();
  const mime = STATIC_MIME[ext] || 'application/octet-stream';
  res.writeHead(200, {
    ...APP_SECURITY_HEADERS,
    'Content-Type': mime,
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(assetPath).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    verifyRequestSecurity(req);

    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      serveIndexHtml(res);
      return;
    }

    if (pathname.startsWith('/api/')) {
      const handled = await handleApiRoute(req, res, url);
      if (!handled) {
        sendJson(res, 404, { error: 'Not found' });
      }
      return;
    }

    if (req.method === 'GET' && serveStaticFile(res, pathname)) {
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(res, err.status, { error: err.message });
      return;
    }
    const message = err?.stderr?.trim() || err?.message || 'Server error';
    sendJson(res, 500, { error: message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`ADB Explorer listening on http://${HOST}:${PORT}`);
  console.log(`Using ADB: ${ADB}`);
  console.log(`Default destination: ${DEFAULT_DEST}`);
  console.log(`SQLite cache: ${DB_PATH}`);
  console.log(`Thumbnail cache: ${THUMB_CACHE_DIR} (${THUMB_WORKERS} persistent workers)`);
});
