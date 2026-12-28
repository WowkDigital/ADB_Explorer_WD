import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFile, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 4321);
const DEFAULT_DEST = path.join(__dirname, 'downloads');
const PUBLIC_INDEX = path.join(__dirname, 'public', 'index.html');
const THUMB_CACHE_DIR = path.join(__dirname, '.thumb-cache');
const THUMB_WORKER_SCRIPT = path.join(__dirname, 'thumb_worker.py');
const DB_PATH = path.join(__dirname, 'adb-explorer.db');
const PYTHON_BIN = process.env.PYTHON_BIN || 'python';

const DIR_CACHE_TTL_MS = 15000;
const THUMB_WORKERS = 4;

function resolveAdbPath() {
  const candidates = [
    process.env.ADB_PATH,
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe')
      : null,
    'C:\\platform-tools\\adb.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'adb';
}

const ADB = resolveAdbPath();
fs.mkdirSync(THUMB_CACHE_DIR, { recursive: true });

// SQLite cache for folder sizes and thumbnail metadata
const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
  CREATE TABLE IF NOT EXISTS folder_sizes (
    path TEXT PRIMARY KEY,
    size_bytes INTEGER NOT NULL,
    size_human TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS thumbs (
    cache_key TEXT PRIMARY KEY,
    remote_path TEXT NOT NULL,
    file_size INTEGER,
    mtime TEXT,
    webp_path TEXT NOT NULL,
    source TEXT,
    created_at INTEGER NOT NULL
  );
`);

const stmtGetFolderSize = db.prepare(
  'SELECT path, size_bytes, size_human, updated_at FROM folder_sizes WHERE path = ?'
);
const stmtUpsertFolderSize = db.prepare(`
  INSERT INTO folder_sizes (path, size_bytes, size_human, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(path) DO UPDATE SET
    size_bytes = excluded.size_bytes,
    size_human = excluded.size_human,
    updated_at = excluded.updated_at
`);
const stmtDeleteFolderSize = db.prepare('DELETE FROM folder_sizes WHERE path = ?');
const stmtGetThumb = db.prepare(
  'SELECT cache_key, webp_path, source FROM thumbs WHERE cache_key = ?'
);
const stmtUpsertThumb = db.prepare(`
  INSERT INTO thumbs (cache_key, remote_path, file_size, mtime, webp_path, source, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(cache_key) DO UPDATE SET
    webp_path = excluded.webp_path,
    source = excluded.source,
    created_at = excluded.created_at
`);

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function normalizeRemotePath(input) {
  let p = String(input || '/sdcard').trim().replace(/\\/g, '/');
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/+/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/sdcard';
}

function execAdb(args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      ADB,
      args,
      {
        encoding: 'utf8',
        maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
        windowsHide: true,
        timeout: opts.timeout ?? 30000,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          return reject(err);
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
    '.svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.avi': 'video/x-msvideo',
    '.mp3': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.flac': 'audio/flac',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.log': 'text/plain; charset=utf-8',
    '.md': 'text/plain; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.html': 'text/plain; charset=utf-8',
    '.js': 'text/plain; charset=utf-8',
    '.py': 'text/plain; charset=utf-8',
    '.zip': 'application/zip',
    '.apk': 'application/vnd.android.package-archive',
  };
  return map[ext] || 'application/octet-stream';
}

function parseDevices(output) {
  const lines = output.split(/\r?\n/).slice(1);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const serial = parts[0];
    const state = parts[1] || 'unknown';
    const meta = {};
    for (const part of parts.slice(2)) {
      const idx = part.indexOf(':');
      if (idx > 0) meta[part.slice(0, idx)] = part.slice(idx + 1);
    }
    if (serial) {
      return {
        serial,
        state,
        model: meta.model ? meta.model.replace(/_/g, ' ') : serial,
        product: meta.product || '',
        device: meta.device || '',
      };
    }
  }
  return null;
}

function parseDf(output) {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const parts = lines[lines.length - 1].split(/\s+/);
  if (parts.length < 5) return null;
  return {
    filesystem: parts[0],
    size: parts[1],
    used: parts[2],
    avail: parts[3],
    usePct: parts[4],
    mount: parts[5] || '/sdcard',
  };
}

const LS_LINE_RE =
  /^([dlcbps-])([rwxstST-]{9})\s+\d+\s+\S+\s+\S+\s+(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})(?:\.\d+)?\s+[+-]\d{4}\s+(.+)$/;

function parseLsOutput(output, dirPath, showHidden) {
  const entries = [];
  const lines = output.split(/\r?\n/);

  for (const line of lines) {
    const m = line.match(LS_LINE_RE);
    if (!m) continue;
    const rawType = m[1];
    const size = Number(m[3]);
    const date = m[4];
    const time = m[5];
    let name = m[6];
    let linkTarget = null;
    let type = 'file';

    if (rawType === 'd') {
      type = 'dir';
    } else if (rawType === 'l') {
      type = 'link';
      const arrowIdx = name.indexOf(' -> ');
      if (arrowIdx !== -1) {
        linkTarget = name.slice(arrowIdx + 4);
        name = name.slice(0, arrowIdx);
      }
    }

    if (name === '.' || name === '..') continue;
    if (!showHidden && name.startsWith('.')) continue;

    const fullPath = dirPath === '/' ? `/${name}` : `${dirPath}/${name}`;
    const ext = type === 'dir' ? '' : path.posix.extname(name).toLowerCase();

    entries.push({
      name,
      path: fullPath,
      type,
      linkTarget,
      size,
      mtime: `${date} ${time}`,
      ext,
    });
  }

  entries.sort((a, b) => {
    const aIsDir = a.type === 'dir';
    const bIsDir = b.type === 'dir';
    if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
    return a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });
  });

  return entries;
}

function attachCachedFolderSizes(entries) {
  return entries.map((entry) => {
    if (entry.type !== 'dir') return entry;
    const cached = stmtGetFolderSize.get(entry.path);
    if (!cached) return entry;
    return {
      ...entry,
      sizeBytes: cached.size_bytes,
      sizeHuman: cached.size_human,
    };
  });
}

// In-memory directory and folder item-count caches
const dirCache = new Map();
const folderCountCache = new Map();

function invalidateDirCache(dirPath) {
  if (!dirPath) {
    dirCache.clear();
    folderCountCache.clear();
    return;
  }
  const norm = normalizeRemotePath(dirPath);
  dirCache.delete(`${norm}|0`);
  dirCache.delete(`${norm}|1`);
  folderCountCache.delete(norm);
}

function invalidateFolderSizeTree(targetPath) {
  const norm = normalizeRemotePath(targetPath);
  stmtDeleteFolderSize.run(norm);
  const parent = path.posix.dirname(norm);
  if (parent && parent !== norm) {
    stmtDeleteFolderSize.run(parent);
  }
}

// Persistent Python thumbnail worker pool
class ThumbWorkerPool {
  constructor(size) {
    this.size = size;
    this.workers = [];
    this.nextId = 1;
    this.inflight = new Map();
    for (let i = 0; i < size; i += 1) {
      this.workers.push(this.createWorker(i));
    }
  }

  createWorker(slot) {
    const proc = spawn(PYTHON_BIN, [THUMB_WORKER_SCRIPT, ADB], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const worker = { slot, proc, pending: new Map(), closed: false };

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const pending = worker.pending.get(msg.id);
      if (!pending) return;
      worker.pending.delete(msg.id);
      if (msg.ok) {
        pending.resolve({ source: msg.source || 'full' });
      } else {
        pending.reject(new Error(msg.error || 'Thumbnail worker failed'));
      }
    });

    proc.stderr.on('data', () => {
      // Suppress stderr noise from Pillow/ADB probing
    });

    const onExit = () => {
      if (worker.closed) return;
      worker.closed = true;
      for (const [, p] of worker.pending) {
        p.reject(new Error('Thumbnail worker exited'));
      }
      worker.pending.clear();
      // Auto-restart worker after brief delay
      setTimeout(() => {
        if (this.workers[slot] === worker) {
          this.workers[slot] = this.createWorker(slot);
        }
      }, 300);
    };

    proc.on('exit', onExit);
    proc.on('error', onExit);
    return worker;
  }

  pickWorker() {
    let best = null;
    for (const w of this.workers) {
      if (w.closed) continue;
      if (!best || w.pending.size < best.pending.size) {
        best = w;
      }
    }
    return best;
  }

  request(cacheKey, remotePath, outPath, maxSize = 360) {
    const existing = this.inflight.get(cacheKey);
    if (existing) return existing;

    const promise = new Promise((resolve, reject) => {
      const worker = this.pickWorker();
      if (!worker) {
        return reject(new Error('No available thumbnail worker'));
      }
      const id = this.nextId++;
      worker.pending.set(id, { resolve, reject });
      const payload = JSON.stringify({ id, remotePath, outPath, maxSize }) + '\n';
      worker.proc.stdin.write(payload, (err) => {
        if (err) {
          worker.pending.delete(id);
          reject(err);
        }
      });
    }).finally(() => {
      this.inflight.delete(cacheKey);
    });

    this.inflight.set(cacheKey, promise);
    return promise;
  }
}

const thumbPool = new ThumbWorkerPool(THUMB_WORKERS);

function streamCachedWebp(res, filePath, source) {
  const headers = {
    'Content-Type': 'image/webp',
    'Cache-Control': 'public, max-age=31536000, immutable',
  };
  if (source) headers['X-Thumb-Source'] = source;
  res.writeHead(200, headers);
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(404);
    res.end();
  });
  stream.pipe(res);
}

// Pull transfer queue
const jobs = [];
let nextJobId = 1;

function recordJob(job) {
  jobs.unshift(job);
  if (jobs.length > 20) jobs.length = 20;
}

function runPullJob(job) {
  (async () => {
    try {
      for (const remotePath of job.paths) {
        job.current = remotePath;
        job.lastLine = `Preparing: ${remotePath}`;

        await new Promise((resolve, reject) => {
          const proc = spawn(ADB, ['pull', '-a', remotePath, job.destDir], {
            windowsHide: true,
          });

          let stderrBuf = '';
          const handleChunk = (chunk, isErr) => {
            const text = chunk.toString('utf8');
            if (isErr) stderrBuf += text;
            const lines = text
              .split(/[\r\n]+/)
              .map((s) => s.trim())
              .filter(Boolean);
            if (lines.length > 0) {
              job.lastLine = lines[lines.length - 1];
            }
          };

          proc.stdout.on('data', (c) => handleChunk(c, false));
          proc.stderr.on('data', (c) => handleChunk(c, true));
          proc.on('error', reject);
          proc.on('close', (code) => {
            if (code === 0) {
              resolve();
            } else {
              const msg = stderrBuf.trim() || `adb pull exited with code ${code}`;
              reject(new Error(msg));
            }
          });
        });

        job.completed += 1;
      }

      job.status = 'done';
      job.current = '';
      job.finishedAt = new Date().toISOString();
      if (!job.lastLine || job.lastLine.startsWith('Preparing:')) {
        job.lastLine = `Pulled ${job.completed}/${job.total}`;
      }
    } catch (err) {
      job.status = 'error';
      job.error = err.message || String(err);
      job.finishedAt = new Date().toISOString();
      job.lastLine = job.error;
    }
  })();
}

function streamRemoteFile(req, res, remotePath, asDownload) {
  const mime = getMimeType(remotePath);
  const fileName = path.posix.basename(remotePath) || 'file';
  const headers = {
    'Content-Type': mime,
    'Cache-Control': asDownload ? 'no-store' : 'private, max-age=300',
  };
  if (asDownload) {
    const encoded = encodeURIComponent(fileName);
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encoded}`;
  }

  const proc = spawn(ADB, ['exec-out', 'cat', remotePath], {
    windowsHide: true,
  });

  let headersSent = false;
  let stderrBuf = '';

  proc.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  proc.stdout.on('data', (chunk) => {
    if (!headersSent) {
      res.writeHead(200, headers);
      headersSent = true;
    }
    if (!res.write(chunk)) {
      proc.stdout.pause();
      res.once('drain', () => proc.stdout.resume());
    }
  });

  proc.on('error', (err) => {
    if (!headersSent) {
      sendJson(res, 500, { error: err.message });
      headersSent = true;
    } else {
      res.end();
    }
  });

  proc.on('close', (code) => {
    if (!headersSent) {
      if (code === 0) {
        res.writeHead(200, headers);
        res.end();
      } else {
        sendJson(res, 404, { error: stderrBuf.trim() || `Failed to read file (code ${code})` });
      }
    } else {
      res.end();
    }
  });

  const killProc = () => {
    if (!proc.killed) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
  };
  req.on('close', killProc);
  res.on('close', killProc);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/') {
      const html = fs.readFileSync(PUBLIC_INDEX, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      const { stdout: devOut } = await execAdb(['devices', '-l']);
      const device = parseDevices(devOut);
      const connected = Boolean(device && device.state === 'device');
      let storage = null;

      if (connected) {
        try {
          const { stdout: dfOut } = await execAdb(['shell', 'df', '-h', '/sdcard']);
          storage = parseDf(dfOut);
        } catch {
          storage = null;
        }
      }

      sendJson(res, 200, {
        connected,
        device,
        storage,
        defaultDest: DEFAULT_DEST,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/list') {
      const dirPath = normalizeRemotePath(url.searchParams.get('path') || '/sdcard');
      const showHidden = url.searchParams.get('hidden') === '1';
      const nocache = url.searchParams.get('nocache') === '1';
      const cacheKey = `${dirPath}|${showHidden ? '1' : '0'}`;

      if (!nocache) {
        const cached = dirCache.get(cacheKey);
        if (cached && Date.now() - cached.ts < DIR_CACHE_TTL_MS) {
          sendJson(res, 200, {
            path: dirPath,
            entries: attachCachedFolderSizes(cached.entries),
            cached: true,
          });
          return;
        }
      }

      const lsTarget = dirPath === '/' ? '/' : `${dirPath}/`;
      const cmd = `ls -la --full-time ${shQuote(lsTarget)}`;
      const { stdout } = await execAdb(['shell', cmd]);
      const entries = parseLsOutput(stdout, dirPath, showHidden);
      dirCache.set(cacheKey, { ts: Date.now(), entries });
      sendJson(res, 200, {
        path: dirPath,
        entries: attachCachedFolderSizes(entries),
        cached: false,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/folder-counts') {
      const dirPath = normalizeRemotePath(url.searchParams.get('path') || '/sdcard');
      const nocache = url.searchParams.get('nocache') === '1';

      if (!nocache) {
        const cached = folderCountCache.get(dirPath);
        if (cached && Date.now() - cached.ts < DIR_CACHE_TTL_MS) {
          sendJson(res, 200, { path: dirPath, counts: cached.counts, cached: true });
          return;
        }
      }

      const lsTarget = dirPath === '/' ? '/' : `${dirPath}/`;
      const cmd = `for d in ${shQuote(lsTarget)}*/; do [ -d "$d" ] || continue; c=$(ls -1A "$d" 2>/dev/null | wc -l); printf '%s\\t%s\\n' "$c" "$d"; done; true`;
      const { stdout } = await execAdb(['shell', cmd], { timeout: 60000 });
      const counts = {};
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const tabIdx = line.indexOf('\t');
        if (tabIdx === -1) continue;
        const count = Number(line.slice(0, tabIdx).trim());
        const folderPath = normalizeRemotePath(line.slice(tabIdx + 1).trim());
        if (Number.isFinite(count) && folderPath) {
          counts[folderPath] = count;
        }
      }
      folderCountCache.set(dirPath, { ts: Date.now(), counts });
      sendJson(res, 200, { path: dirPath, counts, cached: false });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/size') {
      const targetPath = normalizeRemotePath(url.searchParams.get('path') || '/sdcard');
      const refresh = url.searchParams.get('refresh') === '1';

      if (!refresh) {
        const row = stmtGetFolderSize.get(targetPath);
        if (row) {
          sendJson(res, 200, {
            path: targetPath,
            size: row.size_human,
            sizeBytes: row.size_bytes,
            cached: true,
          });
          return;
        }
      }

      const { stdout } = await execAdb(['shell', `du -sk ${shQuote(targetPath)} 2>/dev/null; true`], {
        timeout: 120000,
      });
      const firstLine = stdout.trim().split(/\r?\n/)[0] || '';
      const kb = Number(firstLine.split(/\s+/)[0]);
      const sizeBytes = Number.isFinite(kb) ? kb * 1024 : 0;
      const sizeHuman = formatBytes(sizeBytes);
      stmtUpsertFolderSize.run(targetPath, sizeBytes, sizeHuman, Date.now());
      sendJson(res, 200, {
        path: targetPath,
        size: sizeHuman,
        sizeBytes,
        cached: false,
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sizes-all') {
      const body = await readJsonBody(req);
      const dirPath = normalizeRemotePath(body.path || '/sdcard');
      const lsTarget = dirPath === '/' ? '/' : `${dirPath}/`;
      const cmd = `find ${shQuote(lsTarget)} -mindepth 1 -maxdepth 1 -type d -exec du -sk {} + 2>/dev/null; true`;
      const { stdout } = await execAdb(['shell', cmd], { timeout: 180000 });

      const now = Date.now();
      const sizes = {};
      let count = 0;

      db.exec('BEGIN');
      try {
        for (const rawLine of stdout.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          const tabIdx = line.indexOf('\t');
          if (tabIdx === -1) continue;
          const kb = Number(line.slice(0, tabIdx).trim());
          const folderPath = normalizeRemotePath(line.slice(tabIdx + 1).trim());
          if (!Number.isFinite(kb) || !folderPath) continue;
          const sizeBytes = kb * 1024;
          const sizeHuman = formatBytes(sizeBytes);
          stmtUpsertFolderSize.run(folderPath, sizeBytes, sizeHuman, now);
          sizes[folderPath] = { sizeHuman, sizeBytes };
          count += 1;
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      sendJson(res, 200, { path: dirPath, sizes, count });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/large-files') {
      const dirPath = normalizeRemotePath(url.searchParams.get('path') || '/sdcard');
      const rawMinMb = Number(url.searchParams.get('minMb') || 2048);
      const minMb = Number.isFinite(rawMinMb) ? Math.min(1048576, Math.max(1, Math.round(rawMinMb))) : 2048;
      const includeAndroid = url.searchParams.get('includeAndroid') === '1';
      const lsTarget = dirPath === '/' ? '/' : `${dirPath}/`;

      const cmd =
        dirPath === '/sdcard' && !includeAndroid
          ? `find '/sdcard/' -path '/sdcard/Android' -prune -o -type f -size +${minMb}M -exec stat -c '%s|%Y|%n' {} + 2>/dev/null; true`
          : `find ${shQuote(lsTarget)} -type f -size +${minMb}M -exec stat -c '%s|%Y|%n' {} + 2>/dev/null; true`;

      const { stdout } = await execAdb(['shell', cmd], {
        timeout: 180000,
        maxBuffer: 32 * 1024 * 1024,
      });

      const files = [];
      let totalBytes = 0;
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;
        const firstPipe = line.indexOf('|');
        if (firstPipe === -1) continue;
        const secondPipe = line.indexOf('|', firstPipe + 1);
        if (secondPipe === -1) continue;

        const size = Number(line.slice(0, firstPipe));
        const epoch = Number(line.slice(firstPipe + 1, secondPipe));
        const fullPath = normalizeRemotePath(line.slice(secondPipe + 1));
        if (!Number.isFinite(size) || !fullPath) continue;

        const dt = Number.isFinite(epoch) ? new Date(epoch * 1000) : null;
        const mtime = dt && !Number.isNaN(dt.getTime())
          ? dt.toISOString().slice(0, 19).replace('T', ' ')
          : '';
        const name = path.posix.basename(fullPath);
        const dir = path.posix.dirname(fullPath);
        const ext = path.posix.extname(name).toLowerCase();

        files.push({
          name,
          path: fullPath,
          dir,
          size,
          sizeHuman: formatBytes(size),
          mtime,
          ext,
          type: 'file',
        });
        totalBytes += size;
      }

      files.sort((a, b) => b.size - a.size);
      sendJson(res, 200, {
        path: dirPath,
        minMb,
        count: files.length,
        totalBytes,
        totalHuman: formatBytes(totalBytes),
        files,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/thumb') {
      const rawPath = url.searchParams.get('path');
      if (!rawPath) return sendJson(res, 400, { error: 'Missing path parameter' });
      const remotePath = normalizeRemotePath(rawPath);
      const sizeParam = url.searchParams.get('size') || '';
      const mtimeParam = url.searchParams.get('mtime') || '';
      const ext = path.posix.extname(remotePath).toLowerCase();

      if (ext === '.svg') {
        streamRemoteFile(req, res, remotePath, false);
        return;
      }

      const hash = crypto
        .createHash('sha1')
        .update(`${remotePath}|${sizeParam}|${mtimeParam}`)
        .digest('hex');

      const cachedRow = stmtGetThumb.get(hash);
      if (cachedRow && fs.existsSync(cachedRow.webp_path)) {
        streamCachedWebp(res, cachedRow.webp_path, 'sqlite-hit');
        return;
      }

      const outPath = path.join(THUMB_CACHE_DIR, `${hash}.webp`);
      if (fs.existsSync(outPath)) {
        stmtUpsertThumb.run(
          hash,
          remotePath,
          Number(sizeParam) || 0,
          mtimeParam,
          outPath,
          'disk',
          Date.now()
        );
        streamCachedWebp(res, outPath, 'disk-hit');
        return;
      }

      try {
        const result = await thumbPool.request(hash, remotePath, outPath, 360);
        stmtUpsertThumb.run(
          hash,
          remotePath,
          Number(sizeParam) || 0,
          mtimeParam,
          outPath,
          result.source,
          Date.now()
        );
        streamCachedWebp(res, outPath, result.source);
      } catch {
        // Fallback to raw image stream if thumbnail generation fails for this format
        streamRemoteFile(req, res, remotePath, false);
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/mkdir') {
      const body = await readJsonBody(req);
      const parent = normalizeRemotePath(body.parentPath || '/sdcard');
      const name = String(body.name || '').trim();
      if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
        return sendJson(res, 400, { error: 'Invalid folder name' });
      }
      const fullPath = parent === '/' ? `/${name}` : `${parent}/${name}`;
      await execAdb(['shell', `mkdir -p ${shQuote(fullPath)}`]);
      invalidateDirCache(parent);
      invalidateFolderSizeTree(parent);
      sendJson(res, 200, { ok: true, path: fullPath });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/move') {
      const body = await readJsonBody(req);
      const rawSources = body.sources;
      if (!Array.isArray(rawSources) || rawSources.length === 0) {
        return sendJson(res, 400, { error: 'No files or folders selected to move' });
      }
      const destDir = normalizeRemotePath(body.destDir || '');
      if (!body.destDir || !String(body.destDir).trim().startsWith('/')) {
        return sendJson(res, 400, { error: 'Destination path must start with /' });
      }

      const sources = rawSources.map((s) => normalizeRemotePath(s));
      const parentsToInvalidate = new Set([destDir]);
      const toMove = [];

      for (const src of sources) {
        if (src === destDir || destDir.startsWith(`${src}/`)) {
          return sendJson(res, 400, {
            error: `Cannot move a folder into itself: ${src}`,
          });
        }
        const parent = path.posix.dirname(src);
        parentsToInvalidate.add(parent);
        if (parent !== destDir) {
          toMove.push(src);
        }
      }

      if (toMove.length === 0) {
        return sendJson(res, 200, { ok: true, moved: 0, destDir });
      }

      const quotedSources = toMove.map(shQuote).join(' ');
      await execAdb([
        'shell',
        `mkdir -p ${shQuote(destDir)} && mv -n -t ${shQuote(destDir)} ${quotedSources}`,
      ]);
      for (const p of parentsToInvalidate) {
        invalidateDirCache(p);
        invalidateFolderSizeTree(p);
      }
      for (const s of toMove) {
        invalidateFolderSizeTree(s);
      }
      sendJson(res, 200, { ok: true, moved: toMove.length, destDir });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/delete') {
      const body = await readJsonBody(req);
      const rawPaths = body.paths;
      if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
        return sendJson(res, 400, { error: 'No files or folders selected to delete' });
      }

      const PROTECTED = new Set([
        '/',
        '/sdcard',
        '/storage',
        '/storage/emulated',
        '/storage/emulated/0',
        '/system',
        '/data',
        '/vendor',
        '/proc',
        '/dev',
      ]);

      const normalized = [];
      const parentsToInvalidate = new Set();

      for (const raw of rawPaths) {
        if (typeof raw !== 'string' || !raw.trim().startsWith('/')) {
          return sendJson(res, 400, { error: 'All paths must start with /' });
        }
        const p = normalizeRemotePath(raw);
        if (PROTECTED.has(p)) {
          return sendJson(res, 400, { error: `Refusing to delete protected path: ${p}` });
        }
        normalized.push(p);
        parentsToInvalidate.add(path.posix.dirname(p));
      }

      const quoted = normalized.map(shQuote).join(' ');
      await execAdb(['shell', `rm -rf ${quoted}`], { timeout: 120000 });

      for (const p of parentsToInvalidate) {
        invalidateDirCache(p);
        invalidateFolderSizeTree(p);
      }
      for (const p of normalized) {
        invalidateDirCache(p);
        invalidateFolderSizeTree(p);
      }

      sendJson(res, 200, { ok: true, deleted: normalized.length });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/preview') {
      const rawPath = url.searchParams.get('path');
      if (!rawPath) return sendJson(res, 400, { error: 'Missing path parameter' });
      const filePath = normalizeRemotePath(rawPath);
      streamRemoteFile(req, res, filePath, false);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/download') {
      const rawPath = url.searchParams.get('path');
      if (!rawPath) return sendJson(res, 400, { error: 'Missing path parameter' });
      const filePath = normalizeRemotePath(rawPath);
      streamRemoteFile(req, res, filePath, true);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/pull') {
      const body = await readJsonBody(req);
      const paths = body.paths;
      if (
        !Array.isArray(paths) ||
        paths.length === 0 ||
        !paths.every((p) => typeof p === 'string' && p.trim().startsWith('/'))
      ) {
        return sendJson(res, 400, {
          error: 'paths must be a non-empty array of absolute paths starting with /',
        });
      }

      const destDir = String(body.destDir || '').trim() || DEFAULT_DEST;
      fs.mkdirSync(destDir, { recursive: true });

      const job = {
        id: String(nextJobId++),
        status: 'running',
        destDir,
        paths: paths.map((p) => normalizeRemotePath(p)),
        total: paths.length,
        completed: 0,
        current: '',
        lastLine: 'Starting...',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
      };
      recordJob(job);
      runPullJob(job);

      sendJson(res, 200, { jobId: job.id });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/jobs') {
      sendJson(res, 200, { jobs });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/open-folder') {
      const body = await readJsonBody(req);
      const targetDir = String(body.path || '').trim() || DEFAULT_DEST;
      if (targetDir === DEFAULT_DEST && !fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
      }
      if (!fs.existsSync(targetDir)) {
        return sendJson(res, 404, { error: `Folder does not exist: ${targetDir}` });
      }
      const proc = spawn('explorer.exe', [targetDir], {
        detached: true,
        stdio: 'ignore',
      });
      proc.unref();
      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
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
