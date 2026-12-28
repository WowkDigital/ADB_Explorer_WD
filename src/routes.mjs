import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  DEFAULT_DEST,
  DIR_CACHE_TTL_MS,
  MAX_JSON_BODY_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  MAX_UPLOAD_FILE_BYTES,
  THUMB_CACHE_DIR,
  UPLOAD_STAGING_DIR,
} from './config.mjs';
import {
  APP_SECURITY_HEADERS,
  HttpError,
  SANDBOX_FILE_HEADERS,
  assertAllowedRemoteContainer,
  assertWritableRemoteTarget,
  hasControlChars,
  normalizeRemotePath,
  resolveRemoteUploadTarget,
  validateDeviceSerial,
  validateHostPort,
  validateLocalOpenFolder,
  validateLocalPullDest,
  validatePairingCode,
} from './security.mjs';
import {
  attachCachedFolderSizes,
  db,
  dirCache,
  folderCountCache,
  formatBytes,
  invalidateDirCache,
  invalidateFolderSizeTree,
  stmtGetFolderSize,
  stmtGetThumb,
  stmtUpsertFolderSize,
  stmtUpsertThumb,
} from './db.mjs';
import {
  execAdb,
  getActiveDeviceSerial,
  getDeviceWifiIp,
  parseAllDevices,
  parseDf,
  parseLsOutput,
  resolveActiveDevice,
  setActiveDeviceSerial,
  shQuote,
  streamRemoteFile,
} from './adb.mjs';
import { checkAdbStatus, installPlatformTools } from './adb-installer.mjs';
import { getThumbEngineName, streamCachedWebp, thumbPool } from './thumbs.mjs';
import {
  createPullJob,
  createUploadJob,
  finalizeUploadJob,
  findJob,
  jobs,
  runAdbPushFile,
  serializeJob,
} from './jobs.mjs';
import { addLog, clearLogs, getLogs } from './logger.mjs';

export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...APP_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_JSON_BODY_BYTES) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
        return;
      }
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new HttpError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function streamRequestToStagingFile(req, stagingPath, maxBytes, onProgressBytes) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(stagingPath, { flags: 'wx' });
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      out.destroy();
      reject(err);
    };

    req.on('aborted', () => fail(new HttpError(499, 'Client aborted upload')));
    req.on('error', fail);
    out.on('error', fail);

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        req.destroy();
        fail(new HttpError(413, 'Uploaded file exceeds maximum allowed size'));
        return;
      }
      if (onProgressBytes) onProgressBytes(totalBytes);
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });

    req.on('end', () => {
      if (settled) return;
      out.end(() => {
        if (settled) return;
        settled = true;
        resolve(totalBytes);
      });
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunkQuotedPaths(paths, maxChars = 8_000) {
  const chunks = [];
  let current = [];
  let currentLen = 0;

  for (const p of paths) {
    const qLen = shQuote(p).length + 1;
    if (current.length > 0 && currentLen + qLen > maxChars) {
      chunks.push(current);
      current = [];
      currentLen = 0;
    }
    current.push(p);
    currentLen += qLen;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

function isNameTooLongError(err) {
  const text = `${err?.code || ''} ${err?.message || ''} ${err?.stderr || ''}`;
  return /ENAMETOOLONG|File name too long|Argument list too long|E2BIG/i.test(text);
}

export async function handleApiRoute(req, res, url) {
  const pathname = url.pathname;

  if (req.method === 'GET' && pathname === '/api/status') {
    const adb = await checkAdbStatus();
    if (!adb.available) {
      sendJson(res, 200, {
        connected: false,
        device: null,
        devices: [],
        activeSerial: null,
        adb,
        thumbEngine: getThumbEngineName(),
        storage: null,
        defaultDest: DEFAULT_DEST,
      });
      return true;
    }

    let devices = [];
    try {
      const { stdout: devOut } = await execAdb(['devices', '-l']);
      devices = parseAllDevices(devOut);
    } catch {
      devices = [];
    }

    const device = resolveActiveDevice(devices);
    const connected = Boolean(device && device.state === 'device');
    let storage = null;

    if (connected) {
      try {
        const { stdout: dfOut } = await execAdb(['shell', 'df', '-h', '/sdcard'], {
          deviceSpecific: true,
        });
        storage = parseDf(dfOut);
      } catch {
        storage = null;
      }
    }

    sendJson(res, 200, {
      connected,
      device,
      devices,
      activeSerial: device?.serial || null,
      adb,
      thumbEngine: getThumbEngineName(),
      storage,
      defaultDest: DEFAULT_DEST,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/logs') {
    const sinceId = Number(url.searchParams.get('sinceId') || 0);
    const level = url.searchParams.get('level') || 'all';
    const limit = Number(url.searchParams.get('limit') || 250);
    sendJson(res, 200, getLogs({ sinceId, level, limit }));
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/logs/clear') {
    clearLogs();
    sendJson(res, 200, { ok: true });
    return true;
  }

  // Connection Wizard / ADB management endpoints
  if (req.method === 'POST' && pathname === '/api/adb/install') {
    addLog('info', 'adb', 'Installing Android Platform-Tools');
    const adb = await installPlatformTools();
    sendJson(res, 200, { ok: adb.available, adb });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/restart') {
    addLog('cmd', 'adb', 'Restarting ADB server');
    await execAdb(['kill-server']).catch(() => {});
    await execAdb(['start-server'], { timeout: 15_000 });
    invalidateDirCache();
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/reconnect') {
    addLog('cmd', 'adb', 'Sending ADB reconnect');
    await execAdb(['reconnect', 'offline']).catch(() => {});
    await execAdb(['reconnect']).catch(() => {});
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/select-device') {
    const body = await readJsonBody(req);
    const serial = validateDeviceSerial(body.serial);
    setActiveDeviceSerial(serial);
    invalidateDirCache();
    addLog('info', 'adb', `Selected active device: ${serial}`);
    sendJson(res, 200, { ok: true, activeSerial: serial });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/pair') {
    const body = await readJsonBody(req);
    const hostPort = validateHostPort(body.hostPort);
    const code = validatePairingCode(body.code);
    addLog('cmd', 'adb', `Pairing wirelessly with ${hostPort}`);
    const { stdout, stderr } = await execAdb(['pair', hostPort, code], { timeout: 20_000 });
    const output = `${stdout || ''}\n${stderr || ''}`.trim();
    if (/failed|error/i.test(output)) {
      throw new HttpError(400, output || 'Wireless pairing failed');
    }
    sendJson(res, 200, { ok: true, output: output || `Paired with ${hostPort}` });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/connect') {
    const body = await readJsonBody(req);
    const hostPort = validateHostPort(body.hostPort);
    addLog('cmd', 'adb', `Connecting wirelessly to ${hostPort}`);
    const { stdout, stderr } = await execAdb(['connect', hostPort], { timeout: 15_000 });
    const output = `${stdout || ''}\n${stderr || ''}`.trim();
    if (/failed|unable|cannot/i.test(output)) {
      throw new HttpError(400, output || 'Wireless connection failed');
    }
    invalidateDirCache();
    sendJson(res, 200, { ok: true, output: output || `Connected to ${hostPort}` });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/disconnect') {
    const body = await readJsonBody(req);
    const hostPort = validateHostPort(body.hostPort);
    addLog('cmd', 'adb', `Disconnecting wireless device ${hostPort}`);
    const { stdout, stderr } = await execAdb(['disconnect', hostPort], { timeout: 10_000 });
    if (getActiveDeviceSerial() === hostPort) {
      setActiveDeviceSerial(null);
    }
    invalidateDirCache();
    const output = `${stdout || ''}\n${stderr || ''}`.trim();
    sendJson(res, 200, { ok: true, output: output || `Disconnected ${hostPort}` });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/adb/enable-wifi') {
    const body = await readJsonBody(req);
    let serial = null;
    if (body.serial) {
      serial = validateDeviceSerial(body.serial);
    } else {
      const { stdout: devOut } = await execAdb(['devices', '-l']);
      const devices = parseAllDevices(devOut);
      const usbDev = devices.find((d) => d.state === 'device' && d.transport === 'usb');
      if (!usbDev) {
        throw new HttpError(400, 'No authorized USB device found to switch to Wi-Fi');
      }
      serial = usbDev.serial;
    }

    const ip = await getDeviceWifiIp(serial);
    if (!ip) {
      throw new HttpError(400, 'Could not detect phone Wi-Fi IP. Make sure Wi-Fi is enabled.');
    }

    await execAdb(['-s', serial, 'tcpip', '5555'], { timeout: 15_000 });
    await sleep(1500);

    const hostPort = `${ip}:5555`;
    const { stdout, stderr } = await execAdb(['connect', hostPort], { timeout: 15_000 });
    const output = `${stdout || ''}\n${stderr || ''}`.trim();
    if (/failed|unable|cannot/i.test(output)) {
      throw new HttpError(400, output || `Could not connect to ${hostPort}`);
    }
    setActiveDeviceSerial(hostPort);
    invalidateDirCache();
    sendJson(res, 200, { ok: true, ip, hostPort, output: output || `Connected to ${hostPort}` });
    return true;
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
        return true;
      }
    }

    const lsTarget = dirPath === '/' ? '/' : `${dirPath}/`;
    const cmd = `ls -la --full-time -- ${shQuote(lsTarget)}`;
    const { stdout } = await execAdb(['shell', cmd], { deviceSpecific: true });
    const entries = parseLsOutput(stdout, dirPath, showHidden);
    dirCache.set(cacheKey, { ts: Date.now(), entries });
    sendJson(res, 200, {
      path: dirPath,
      entries: attachCachedFolderSizes(entries),
      cached: false,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/folder-counts') {
    const dirPath = normalizeRemotePath(url.searchParams.get('path') || '/sdcard');
    const nocache = url.searchParams.get('nocache') === '1';

    if (!nocache) {
      const cached = folderCountCache.get(dirPath);
      if (cached && Date.now() - cached.ts < DIR_CACHE_TTL_MS) {
        sendJson(res, 200, { path: dirPath, counts: cached.counts, cached: true });
        return true;
      }
    }

    const lsTarget = dirPath === '/' ? '/' : `${dirPath}/`;
    const cmd = `for d in ${shQuote(lsTarget)}*/; do [ -d "$d" ] || continue; c=$(ls -1A -- "$d" 2>/dev/null | wc -l); printf '%s\\t%s\\n' "$c" "$d"; done; true`;
    const { stdout } = await execAdb(['shell', cmd], { timeout: 60_000, deviceSpecific: true });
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
    return true;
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
        return true;
      }
    }

    const { stdout } = await execAdb(
      ['shell', `du -sk -- ${shQuote(targetPath)} 2>/dev/null; true`],
      { timeout: 120_000, deviceSpecific: true }
    );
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
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/sizes-all') {
    const body = await readJsonBody(req);
    const dirPath = normalizeRemotePath(body.path || '/sdcard');
    const lsTarget = dirPath === '/' ? '/' : `${dirPath}/`;
    const cmd = `find ${shQuote(lsTarget)} -mindepth 1 -maxdepth 1 -type d -exec du -sk -- {} + 2>/dev/null; true`;
    const { stdout } = await execAdb(['shell', cmd], { timeout: 180_000, deviceSpecific: true });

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
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/large-files') {
    const dirPath = normalizeRemotePath(url.searchParams.get('path') || '/sdcard');
    const rawMinMb = Number(url.searchParams.get('minMb') || 2048);
    const minMb = Number.isFinite(rawMinMb)
      ? Math.min(1_048_576, Math.max(1, Math.round(rawMinMb)))
      : 2048;
    const includeAndroid = url.searchParams.get('includeAndroid') === '1';
    const lsTarget = dirPath === '/' ? '/' : `${dirPath}/`;

    const cmd =
      dirPath === '/sdcard' && !includeAndroid
        ? `find '/sdcard/' -path '/sdcard/Android' -prune -o -type f -size +${minMb}M -exec stat -c '%s|%Y|%n' {} + 2>/dev/null; true`
        : `find ${shQuote(lsTarget)} -type f -size +${minMb}M -exec stat -c '%s|%Y|%n' {} + 2>/dev/null; true`;

    const { stdout } = await execAdb(['shell', cmd], {
      timeout: 180_000,
      maxBuffer: 32 * 1024 * 1024,
      deviceSpecific: true,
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
      const mtime =
        dt && !Number.isNaN(dt.getTime())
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
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/thumb') {
    const rawPath = url.searchParams.get('path');
    if (!rawPath) throw new HttpError(400, 'Missing path parameter');
    const remotePath = normalizeRemotePath(rawPath);
    const sizeParam = url.searchParams.get('size') || '';
    const mtimeParam = url.searchParams.get('mtime') || '';
    const ext = path.posix.extname(remotePath).toLowerCase();

    if (ext === '.svg') {
      streamRemoteFile(req, res, remotePath, { asDownload: false, sendJson });
      return true;
    }

    const hash = crypto
      .createHash('sha1')
      .update(`${remotePath}|${sizeParam}|${mtimeParam}`)
      .digest('hex');

    const cachedRow = stmtGetThumb.get(hash);
    if (cachedRow && fs.existsSync(cachedRow.webp_path)) {
      streamCachedWebp(res, cachedRow.webp_path, 'sqlite-hit');
      return true;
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
      return true;
    }

    try {
      const result = await thumbPool.request(hash, remotePath, outPath, 360);
      if (result.buffer) {
        res.writeHead(200, {
          ...SANDBOX_FILE_HEADERS,
          'Content-Type': result.contentType || 'image/jpeg',
          'Cache-Control': 'private, max-age=3600',
          'X-Thumb-Source': result.source,
        });
        res.end(result.buffer);
        return true;
      }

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
      streamRemoteFile(req, res, remotePath, { asDownload: false, sendJson });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mkdir') {
    const body = await readJsonBody(req);
    const parent = normalizeRemotePath(body.parentPath || '/sdcard');
    assertAllowedRemoteContainer(parent, 'create folder in');
    const name = String(body.name || '').trim();
    if (!name || name === '.' || name === '..' || /[\\/]/u.test(name) || hasControlChars(name)) {
      throw new HttpError(400, 'Invalid folder name');
    }
    const fullPath = parent === '/' ? `/${name}` : `${parent}/${name}`;
    const normFull = normalizeRemotePath(fullPath);
    assertWritableRemoteTarget(normFull, 'create');

    await execAdb(['shell', `mkdir -p -- ${shQuote(normFull)}`], { deviceSpecific: true });
    addLog('cmd', 'api', `Created folder: ${normFull}`);
    invalidateDirCache(parent);
    invalidateFolderSizeTree(parent);
    sendJson(res, 200, { ok: true, path: normFull });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/move') {
    const body = await readJsonBody(req);
    const rawSources = body.sources;
    if (!Array.isArray(rawSources) || rawSources.length === 0) {
      throw new HttpError(400, 'No files or folders selected to move');
    }
    if (!body.destDir || !String(body.destDir).trim().startsWith('/')) {
      throw new HttpError(400, 'Destination path must start with /');
    }
    const destDir = normalizeRemotePath(body.destDir);
    assertAllowedRemoteContainer(destDir, 'move items into');

    const sources = rawSources.map((s) => {
      if (typeof s !== 'string' || !s.trim().startsWith('/')) {
        throw new HttpError(400, 'All source paths must start with /');
      }
      const norm = normalizeRemotePath(s);
      assertWritableRemoteTarget(norm, 'move');
      return norm;
    });

    const parentsToInvalidate = new Set([destDir]);
    const toMove = [];

    for (const src of sources) {
      if (src === destDir || destDir.startsWith(`${src}/`)) {
        throw new HttpError(400, `Cannot move a folder into itself: ${src}`);
      }
      const parent = path.posix.dirname(src);
      parentsToInvalidate.add(parent);
      if (parent !== destDir) {
        toMove.push(src);
      }
    }

    if (toMove.length === 0) {
      sendJson(res, 200, { ok: true, moved: 0, destDir });
      return true;
    }

    await execAdb(['shell', `mkdir -p -- ${shQuote(destDir)}`], { deviceSpecific: true });

    const chunks = chunkQuotedPaths(toMove, 8_000);
    let movedCount = 0;

    for (const chunk of chunks) {
      const quotedChunk = chunk.map(shQuote).join(' ');
      try {
        await execAdb(
          ['shell', `mv -n -t ${shQuote(destDir)} -- ${quotedChunk}`],
          { timeout: 120_000, deviceSpecific: true }
        );
        movedCount += chunk.length;
      } catch (err) {
        if (!isNameTooLongError(err)) throw err;
        addLog('warn', 'adb', `Bulk move hit length limit (${chunk.length} items); retrying individually`);
        for (const src of chunk) {
          const parentDir = path.posix.dirname(src);
          const baseName = path.posix.basename(src);
          try {
            await execAdb(
              ['shell', `cd -- ${shQuote(parentDir)} && mv -n -t ${shQuote(destDir)} -- ${shQuote(baseName)}`],
              { timeout: 120_000, deviceSpecific: true }
            );
            movedCount += 1;
          } catch (singleErr) {
            const msg = isNameTooLongError(singleErr)
              ? `File name too long on device: ${baseName}`
              : (singleErr?.stderr?.trim() || singleErr?.message || `Failed to move: ${baseName}`);
            addLog('error', 'adb', msg, src);
            throw new HttpError(400, msg);
          }
        }
      }
    }

    addLog('cmd', 'api', `Moved ${movedCount} item(s) to ${destDir}`, `${chunks.length} batch(es)`);
    for (const p of parentsToInvalidate) {
      invalidateDirCache(p);
      invalidateFolderSizeTree(p);
    }
    for (const s of toMove) {
      invalidateFolderSizeTree(s);
    }
    sendJson(res, 200, { ok: true, moved: movedCount, destDir });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/delete') {
    const body = await readJsonBody(req);
    const rawPaths = body.paths;
    if (!Array.isArray(rawPaths) || rawPaths.length === 0) {
      throw new HttpError(400, 'No files or folders selected to delete');
    }

    const normalized = [];
    const parentsToInvalidate = new Set();

    for (const raw of rawPaths) {
      if (typeof raw !== 'string' || !raw.trim().startsWith('/')) {
        throw new HttpError(400, 'All paths must start with /');
      }
      const p = normalizeRemotePath(raw);
      assertWritableRemoteTarget(p, 'delete');
      normalized.push(p);
      parentsToInvalidate.add(path.posix.dirname(p));
    }

    const chunks = chunkQuotedPaths(normalized, 8_000);
    let deletedCount = 0;

    for (const chunk of chunks) {
      const quotedChunk = chunk.map(shQuote).join(' ');
      try {
        await execAdb(['shell', `rm -rf -- ${quotedChunk}`], {
          timeout: 120_000,
          deviceSpecific: true,
        });
        deletedCount += chunk.length;
      } catch (err) {
        if (!isNameTooLongError(err)) throw err;
        addLog('warn', 'adb', `Bulk delete hit length limit (${chunk.length} items); retrying individually`);
        for (const target of chunk) {
          const parentDir = path.posix.dirname(target);
          const baseName = path.posix.basename(target);
          try {
            await execAdb(
              ['shell', `cd -- ${shQuote(parentDir)} && rm -rf -- ${shQuote(baseName)}`],
              { timeout: 120_000, deviceSpecific: true }
            );
            deletedCount += 1;
          } catch (singleErr) {
            const msg = isNameTooLongError(singleErr)
              ? `File name too long on device: ${baseName}`
              : (singleErr?.stderr?.trim() || singleErr?.message || `Failed to delete: ${baseName}`);
            addLog('error', 'adb', msg, target);
            throw new HttpError(400, msg);
          }
        }
      }
    }

    addLog('cmd', 'api', `Deleted ${deletedCount} item(s)`, `${chunks.length} batch(es)`);
    for (const p of parentsToInvalidate) {
      invalidateDirCache(p);
      invalidateFolderSizeTree(p);
    }
    for (const p of normalized) {
      invalidateDirCache(p);
      invalidateFolderSizeTree(p);
    }

    sendJson(res, 200, { ok: true, deleted: deletedCount });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/preview') {
    const rawPath = url.searchParams.get('path');
    if (!rawPath) throw new HttpError(400, 'Missing path parameter');
    const filePath = normalizeRemotePath(rawPath);
    const rawMax = Number(url.searchParams.get('maxBytes') || 0);
    const maxBytes =
      Number.isFinite(rawMax) && rawMax > 0
        ? Math.min(MAX_TEXT_PREVIEW_BYTES, Math.max(1024, Math.round(rawMax)))
        : 0;
    streamRemoteFile(req, res, filePath, { asDownload: false, maxBytes, sendJson });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/download') {
    const rawPath = url.searchParams.get('path');
    if (!rawPath) throw new HttpError(400, 'Missing path parameter');
    const filePath = normalizeRemotePath(rawPath);
    streamRemoteFile(req, res, filePath, { asDownload: true, sendJson });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/upload/init') {
    const body = await readJsonBody(req);
    const destDir = normalizeRemotePath(body.destDir || '/sdcard');
    assertAllowedRemoteContainer(destDir, 'upload into');
    const total = Math.max(1, Math.min(50_000, Number(body.total) || 1));
    const totalBytes = Math.max(0, Number(body.totalBytes) || 0);
    const job = createUploadJob(destDir, total, totalBytes);
    sendJson(res, 200, { jobId: job.id });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/upload/finish') {
    const body = await readJsonBody(req);
    const job = findJob(body.jobId);
    if (!job || job.kind !== 'push') {
      throw new HttpError(404, 'Upload job not found');
    }
    finalizeUploadJob(job, body.error ? String(body.error) : null);
    sendJson(res, 200, { ok: true, status: job.status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/upload') {
    const rawDestDir = url.searchParams.get('destDir') || '/sdcard';
    const rawRelPath = url.searchParams.get('relPath') || '';
    const jobIdParam = url.searchParams.get('jobId') || '';
    const hintedFileBytes = Math.max(0, Number(url.searchParams.get('fileBytes') || 0) || 0);

    const { destDir, remoteFilePath } = resolveRemoteUploadTarget(rawDestDir, rawRelPath);
    const remoteParentDir = path.posix.dirname(remoteFilePath);

    let job = findJob(jobIdParam);
    const autoCreatedJob = !job;
    if (!job) {
      job = createUploadJob(destDir, 1, hintedFileBytes);
    }

    const stagingPath = path.join(UPLOAD_STAGING_DIR, `${crypto.randomUUID()}.part`);

    try {
      job.current = remoteFilePath;
      job.currentFileBytes = hintedFileBytes;
      job.currentFileTransferred = 0;
      job.lastLine = 'Receiving upload stream...';

      const bytesWritten = await streamRequestToStagingFile(
        req,
        stagingPath,
        MAX_UPLOAD_FILE_BYTES,
        (bytes) => {
          job.currentFileTransferred = Math.round(bytes * 0.2);
          job.lastLine = `Receiving (${formatBytes(bytes)})...`;
        }
      );

      job.currentFileBytes = Math.max(job.currentFileBytes, bytesWritten);
      job.currentFileTransferred = Math.round(bytesWritten * 0.2);

      try {
        await execAdb(
          [
            'shell',
            `if [ -d ${shQuote(remoteFilePath)} ]; then exit 21; fi; mkdir -p -- ${shQuote(remoteParentDir)}`,
          ],
          { deviceSpecific: true }
        );
      } catch (err) {
        if (err && err.code === 21) {
          throw new HttpError(
            400,
            `Cannot overwrite an existing folder with a file: ${remoteFilePath}`
          );
        }
        throw err;
      }

      job.lastLine = `Pushing over ADB (${formatBytes(bytesWritten)})...`;
      await runAdbPushFile(
        stagingPath,
        remoteFilePath,
        (line) => {
          job.lastLine = line;
        },
        (pct) => {
          job.currentFileTransferred = Math.round(bytesWritten * (0.2 + 0.8 * (pct / 100)));
        }
      );

      job.paths.push(remoteFilePath);
      job.completedBytes += bytesWritten;
      job.currentFileTransferred = 0;
      job.currentFileBytes = 0;
      if (job.completedBytes > job.totalBytes) {
        job.totalBytes = job.completedBytes;
      }
      job.completed += 1;
      if (autoCreatedJob || job.completed >= job.total) {
        finalizeUploadJob(job, null);
      }

      invalidateDirCache(destDir);
      invalidateDirCache(remoteParentDir);
      invalidateFolderSizeTree(destDir);
      invalidateFolderSizeTree(remoteParentDir);

      sendJson(res, 200, {
        ok: true,
        jobId: job.id,
        path: remoteFilePath,
        bytes: bytesWritten,
      });
    } catch (err) {
      job.currentFileTransferred = 0;
      job.currentFileBytes = 0;
      if (autoCreatedJob) {
        finalizeUploadJob(job, err.message || 'Upload failed');
      }
      throw err;
    } finally {
      fs.rmSync(stagingPath, { force: true });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/pull') {
    const body = await readJsonBody(req);
    const paths = body.paths;
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      !paths.every((p) => typeof p === 'string' && p.trim().startsWith('/'))
    ) {
      throw new HttpError(
        400,
        'paths must be a non-empty array of absolute paths starting with /'
      );
    }

    const destDir = validateLocalPullDest(body.destDir);
    fs.mkdirSync(destDir, { recursive: true });

    const normPaths = paths.map((p) => normalizeRemotePath(p));
    const hintedTotalBytes = Math.max(0, Number(body.totalBytes) || 0);
    const job = createPullJob(normPaths, destDir, hintedTotalBytes);

    sendJson(res, 200, { jobId: job.id });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/jobs') {
    sendJson(res, 200, { jobs: jobs.map(serializeJob) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/open-folder') {
    const body = await readJsonBody(req);
    const targetDir = validateLocalOpenFolder(body.path);
    const proc = spawn('explorer.exe', [targetDir], {
      detached: true,
      stdio: 'ignore',
    });
    proc.unref();
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
