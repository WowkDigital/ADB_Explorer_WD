import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { getAdbPath } from './config.mjs';
import { addLog } from './logger.mjs';
import { SANDBOX_FILE_HEADERS } from './security.mjs';

let activeDeviceSerial = null;

export function getActiveDeviceSerial() {
  return activeDeviceSerial;
}

export function setActiveDeviceSerial(serial) {
  activeDeviceSerial = serial || null;
}

export function getDeviceSelectArgs(serialOverride = null) {
  const target = serialOverride || activeDeviceSerial;
  return target ? ['-s', target] : [];
}

export function resolveActiveDevice(devices) {
  if (!Array.isArray(devices) || devices.length === 0) {
    activeDeviceSerial = null;
    return null;
  }
  if (activeDeviceSerial) {
    const existing = devices.find((d) => d.serial === activeDeviceSerial);
    if (existing) return existing;
  }
  const authorized = devices.find((d) => d.state === 'device');
  if (authorized) {
    activeDeviceSerial = authorized.serial;
    return authorized;
  }
  activeDeviceSerial = null;
  return devices[0];
}

export function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function execAdb(args, opts = {}) {
  const fullArgs = opts.deviceSpecific ? [...getDeviceSelectArgs(opts.serial), ...args] : args;
  return new Promise((resolve, reject) => {
    execFile(
      getAdbPath(),
      fullArgs,
      {
        encoding: 'utf8',
        maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
        windowsHide: true,
        timeout: opts.timeout ?? 30_000,
      },
      (err, stdout, stderr) => {
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          const cmdSummary = fullArgs.join(' ').slice(0, 240);
          addLog('error', 'adb', `ADB command failed`, `${cmdSummary}\n${(stderr || err.message || '').trim()}`);
          return reject(err);
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

export async function getDeviceWifiIp(serial) {
  const args = [
    ...getDeviceSelectArgs(serial),
    'shell',
    'ip -f inet addr show wlan0 2>/dev/null || ip route 2>/dev/null',
  ];
  const { stdout } = await execAdb(args, { timeout: 10_000 });
  const text = stdout || '';

  const inetMatch = text.match(/inet\s+(\d{1,3}(?:\.\d{1,3}){3})\/\d+/);
  if (inetMatch && !inetMatch[1].startsWith('127.')) {
    return inetMatch[1];
  }

  const srcMatch = text.match(/\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})\b/);
  if (srcMatch && !srcMatch[1].startsWith('127.')) {
    return srcMatch[1];
  }

  return null;
}

export function getRemoteMimeType(filePath) {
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
    '.xml': 'text/plain; charset=utf-8',
    '.html': 'text/plain; charset=utf-8',
    '.js': 'text/plain; charset=utf-8',
    '.py': 'text/plain; charset=utf-8',
    '.zip': 'application/zip',
    '.apk': 'application/vnd.android.package-archive',
  };
  return map[ext] || 'application/octet-stream';
}

export function parseAllDevices(output) {
  const devices = [];
  const lines = String(output || '').split(/\r?\n/).slice(1);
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
      devices.push({
        serial,
        state,
        model: meta.model ? meta.model.replace(/_/g, ' ') : serial,
        product: meta.product || '',
        device: meta.device || '',
        transport: serial.includes(':') ? 'wifi' : 'usb',
      });
    }
  }
  return devices;
}

export function parseDevices(output) {
  const all = parseAllDevices(output);
  return all[0] || null;
}

export function parseDf(output) {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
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

export function parseLsOutput(output, dirPath, showHidden) {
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

export function streamRemoteFile(req, res, remotePath, { asDownload = false, maxBytes = 0, sendJson }) {
  const mime = getRemoteMimeType(remotePath);
  const fileName = path.posix.basename(remotePath) || 'file';
  const headers = {
    ...SANDBOX_FILE_HEADERS,
    'Content-Type': mime,
    'Cache-Control': asDownload ? 'no-store' : 'private, max-age=300',
  };
  if (asDownload) {
    const encoded = encodeURIComponent(fileName);
    headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encoded}`;
  }

  const baseArgs =
    maxBytes > 0
      ? ['exec-out', 'head', '-c', String(maxBytes + 1), remotePath]
      : ['exec-out', 'cat', remotePath];
  const adbArgs = [...getDeviceSelectArgs(), ...baseArgs];

  const proc = spawn(getAdbPath(), adbArgs, {
    windowsHide: true,
  });

  let headersSent = false;
  let stderrBuf = '';
  let sentBytes = 0;

  proc.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  if (maxBytes > 0) {
    const chunks = [];
    let total = 0;
    proc.stdout.on('data', (chunk) => {
      total += chunk.length;
      chunks.push(chunk);
      if (total > maxBytes + 1) {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }
    });

    proc.on('error', (err) => {
      if (!headersSent) {
        headersSent = true;
        sendJson(res, 500, { error: err.message });
      }
    });

    proc.on('close', (code) => {
      if (headersSent) return;
      headersSent = true;
      const buf = Buffer.concat(chunks);
      if (buf.length === 0 && code !== 0) {
        sendJson(res, 404, { error: stderrBuf.trim() || `Failed to read file (code ${code})` });
        return;
      }
      const truncated = buf.length > maxBytes;
      const slice = truncated ? buf.subarray(0, maxBytes) : buf;
      if (truncated) headers['X-Preview-Truncated'] = '1';
      res.writeHead(200, headers);
      res.end(slice);
    });
  } else {
    proc.stdout.on('data', (chunk) => {
      if (!headersSent) {
        res.writeHead(200, headers);
        headersSent = true;
      }
      sentBytes += chunk.length;
      if (!res.write(chunk)) {
        proc.stdout.pause();
        res.once('drain', () => proc.stdout.resume());
      }
    });

    proc.on('error', (err) => {
      if (!headersSent) {
        headersSent = true;
        sendJson(res, 500, { error: err.message });
      } else {
        res.end();
      }
    });

    proc.on('close', (code) => {
      if (!headersSent) {
        headersSent = true;
        if (code === 0 && sentBytes === 0) {
          res.writeHead(200, headers);
          res.end();
        } else {
          sendJson(res, 404, { error: stderrBuf.trim() || `Failed to read file (code ${code})` });
        }
      } else {
        res.end();
      }
    });
  }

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
