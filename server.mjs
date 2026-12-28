import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  DB_PATH,
  DEFAULT_DEST,
  HOST,
  PORT,
  PUBLIC_INDEX,
  THUMB_CACHE_DIR,
  THUMB_CONCURRENCY,
  getAdbPath,
  getAdbSource,
} from './src/config.mjs';
import {
  APP_SECURITY_HEADERS,
  CSRF_TOKEN,
  HttpError,
  resolveSafeStaticAsset,
  verifyRequestSecurity,
} from './src/security.mjs';
import { handleApiRoute, sendJson } from './src/routes.mjs';
import { getThumbEngineName } from './src/thumbs.mjs';
import { addLog } from './src/logger.mjs';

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

function openBrowser(targetUrl) {
  try {
    let proc;
    if (process.platform === 'win32') {
      proc = spawn('cmd.exe', ['/c', 'start', '', targetUrl], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
    } else if (process.platform === 'darwin') {
      proc = spawn('open', [targetUrl], { detached: true, stdio: 'ignore' });
    } else {
      proc = spawn('xdg-open', [targetUrl], { detached: true, stdio: 'ignore' });
    }
    proc.on('error', () => {});
    proc.unref();
  } catch {
    // ignore browser launch errors
  }
}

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
      addLog('warn', 'api', `${req.method} ${req.url} -> ${err.status}`, err.message);
      sendJson(res, err.status, { error: err.message });
      return;
    }
    const message = err?.stderr?.trim() || err?.message || 'Server error';
    addLog('error', 'server', `${req.method} ${req.url} -> 500`, message);
    sendJson(res, 500, { error: message });
  }
});

const shouldOpen = process.argv.includes('--open');

server.listen(PORT, HOST, () => {
  const appUrl = `http://${HOST}:${PORT}`;
  addLog(
    'info',
    'server',
    `ADB Explorer started on ${appUrl}`,
    `ADB (${getAdbSource()}): ${getAdbPath()} | thumbs: ${getThumbEngineName()}`
  );
  console.log(`ADB Explorer listening on ${appUrl}`);
  console.log(`Using ADB (${getAdbSource()}): ${getAdbPath()}`);
  console.log(`Default destination: ${DEFAULT_DEST}`);
  console.log(`SQLite cache: ${DB_PATH}`);
  console.log(`Thumbnail engine: ${getThumbEngineName()} (cache: ${THUMB_CACHE_DIR}, concurrency: ${THUMB_CONCURRENCY})`);
  if (shouldOpen) {
    openBrowser(appUrl);
  }
});
