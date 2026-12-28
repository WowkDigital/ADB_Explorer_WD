import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_DEST, PORT, PUBLIC_DIR, ROOT_DIR } from './config.mjs';

export const CSRF_TOKEN = crypto.randomBytes(32).toString('hex');

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const ALLOWED_HOSTS = new Set([
  `127.0.0.1:${PORT}`,
  `localhost:${PORT}`,
  `[::1]:${PORT}`,
  '127.0.0.1',
  'localhost',
  '[::1]',
]);

const ALLOWED_ORIGINS = new Set([
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
  `http://[::1]:${PORT}`,
]);

export const APP_SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; frame-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
});

export const SANDBOX_FILE_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
});

function safeTokenEquals(provided, expected) {
  if (typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyRequestSecurity(req) {
  const host = String(req.headers.host || '').trim().toLowerCase();
  if (!host || !ALLOWED_HOSTS.has(host)) {
    throw new HttpError(403, 'Forbidden Host header (DNS rebinding protection)');
  }

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    throw new HttpError(403, 'Cross-site requests are forbidden');
  }

  const origin = req.headers.origin;
  if (origin !== undefined) {
    const normOrigin = String(origin).trim().toLowerCase();
    if (!ALLOWED_ORIGINS.has(normOrigin)) {
      throw new HttpError(403, 'Forbidden Origin header');
    }
  }

  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    const reqPathname = String(req.url || '/').split('?')[0];
    const contentType = String(req.headers['content-type'] || '').trim().toLowerCase();
    const isBinaryUpload = reqPathname === '/api/upload';

    if (isBinaryUpload) {
      if (!contentType.startsWith('application/octet-stream')) {
        throw new HttpError(415, 'Content-Type must be application/octet-stream');
      }
    } else if (!contentType.startsWith('application/json')) {
      throw new HttpError(415, 'Content-Type must be application/json');
    }

    const token = req.headers['x-csrf-token'];
    if (!safeTokenEquals(Array.isArray(token) ? token[0] : token, CSRF_TOKEN)) {
      throw new HttpError(403, 'Invalid or missing CSRF token');
    }
  }
}

export function hasControlChars(value) {
  return /[\x00-\x1f\x7f]/.test(String(value));
}

export function validateHostPort(raw) {
  const value = String(raw ?? '').trim();
  if (!value || hasControlChars(value)) {
    throw new HttpError(400, 'Address must be in IPv4:port format (e.g. 192.168.1.50:5555)');
  }
  const match = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{1,5})$/);
  if (!match) {
    throw new HttpError(400, 'Address must be in IPv4:port format (e.g. 192.168.1.50:5555)');
  }
  for (let i = 1; i <= 4; i += 1) {
    const octet = Number(match[i]);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      throw new HttpError(400, 'Invalid IPv4 address octet');
    }
  }
  const port = Number(match[5]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HttpError(400, 'Port must be between 1 and 65535');
  }
  return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}.${Number(match[4])}:${port}`;
}

export function validatePairingCode(raw) {
  const code = String(raw ?? '').trim();
  if (!/^\d{6}$/.test(code)) {
    throw new HttpError(400, 'Pairing code must be exactly 6 digits');
  }
  return code;
}

export function validateDeviceSerial(raw) {
  const serial = String(raw ?? '').trim();
  if (!serial || serial.startsWith('-') || !/^[A-Za-z0-9._:-]{1,128}$/.test(serial)) {
    throw new HttpError(400, 'Invalid device serial');
  }
  return serial;
}

export function normalizeRemotePath(input) {
  const raw = String(input ?? '/sdcard');
  if (hasControlChars(raw)) {
    throw new HttpError(400, 'Path contains invalid control characters');
  }
  let p = raw.trim().replace(/\\/g, '/');
  if (!p.startsWith('/')) p = '/' + p;
  p = path.posix.normalize(p);
  if (!p.startsWith('/')) p = '/' + p;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/sdcard';
}

export const PROTECTED_REMOTE_PATHS = new Set([
  '/',
  '/sdcard',
  '/storage',
  '/storage/emulated',
  '/storage/emulated/0',
  '/storage/self',
  '/storage/self/primary',
  '/mnt',
  '/system',
  '/data',
  '/vendor',
  '/proc',
  '/dev',
  '/acct',
  '/apex',
  '/efs',
  '/persist',
  '/metadata',
  '/odm',
  '/product',
]);

export function isWritableRemoteTarget(normPath) {
  if (PROTECTED_REMOTE_PATHS.has(normPath)) return false;
  if (normPath.startsWith('/sdcard/')) {
    return normPath.length > '/sdcard/'.length;
  }
  if (normPath.startsWith('/storage/emulated/0/')) {
    return normPath.length > '/storage/emulated/0/'.length;
  }
  if (normPath.startsWith('/storage/self/primary/')) {
    return normPath.length > '/storage/self/primary/'.length;
  }
  if (normPath.startsWith('/storage/')) {
    const parts = normPath.split('/').filter(Boolean);
    if (parts.length >= 3 && parts[1] !== 'emulated' && parts[1] !== 'self') {
      return true;
    }
  }
  return false;
}

export function isAllowedRemoteContainer(normPath) {
  if (
    normPath === '/sdcard' ||
    normPath === '/storage/emulated/0' ||
    normPath === '/storage/self/primary' ||
    /^\/storage\/(?!emulated$|self$)[^/]+$/.test(normPath)
  ) {
    return true;
  }
  return isWritableRemoteTarget(normPath);
}

export function assertWritableRemoteTarget(normPath, action = 'modify') {
  if (PROTECTED_REMOTE_PATHS.has(normPath)) {
    throw new HttpError(400, `Refusing to ${action} protected path: ${normPath}`);
  }
  if (!isWritableRemoteTarget(normPath)) {
    throw new HttpError(
      400,
      `Refusing to ${action} path outside user storage: ${normPath}`
    );
  }
}

export function assertAllowedRemoteContainer(normPath, action = 'write into') {
  if (!isAllowedRemoteContainer(normPath)) {
    throw new HttpError(
      400,
      `Refusing to ${action} path outside user storage: ${normPath}`
    );
  }
}

export function resolveRemoteUploadTarget(rawDestDir, rawRelPath) {
  const destDir = normalizeRemotePath(rawDestDir || '/sdcard');
  assertAllowedRemoteContainer(destDir, 'upload into');

  if (typeof rawRelPath !== 'string' || !rawRelPath.trim() || hasControlChars(rawRelPath)) {
    throw new HttpError(400, 'Invalid relative upload path');
  }

  const normalizedRel = rawRelPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalizedRel) {
    throw new HttpError(400, 'Invalid relative upload path');
  }

  const segments = normalizedRel.split('/');
  if (segments.length === 0 || segments.length > 32) {
    throw new HttpError(400, 'Invalid relative upload path depth');
  }

  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.length > 255) {
      throw new HttpError(400, 'Invalid segment in relative upload path');
    }
  }

  const cleanRel = segments.join('/');
  const remoteFilePath = normalizeRemotePath(`${destDir}/${cleanRel}`);
  const expectedPrefix = destDir === '/' ? '/' : `${destDir}/`;
  if (!remoteFilePath.startsWith(expectedPrefix)) {
    throw new HttpError(400, 'Upload target escapes destination folder');
  }
  assertWritableRemoteTarget(remoteFilePath, 'upload');

  return { destDir, cleanRel, remoteFilePath };
}

function assertSafeLocalString(raw) {
  if (hasControlChars(raw)) {
    throw new HttpError(400, 'Local path contains invalid control characters');
  }
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new HttpError(400, 'Network UNC paths are not allowed');
  }
  if (process.platform === 'win32') {
    if (raw.startsWith('/') || raw.startsWith('-')) {
      throw new HttpError(400, 'Invalid local Windows path');
    }
    if (!/^[A-Za-z]:[\\/]/.test(raw)) {
      throw new HttpError(400, 'Local path must be an absolute drive path (e.g. C:\\...)');
    }
  }
}

function isSameOrInside(childPath, parentPath) {
  const rel = path.relative(parentPath, childPath);
  if (!rel) return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

function getBlockedLocalRoots() {
  const roots = [
    process.env.SystemRoot || 'C:\\Windows',
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    process.env.ProgramData || 'C:\\ProgramData',
  ];
  if (process.env.APPDATA) {
    roots.push(
      path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
    );
  }
  if (process.env.USERPROFILE) {
    roots.push(path.join(process.env.USERPROFILE, '.ssh'));
    roots.push(path.join(process.env.USERPROFILE, '.gnupg'));
  }
  return roots.filter(Boolean).map((p) => path.resolve(p));
}

export function validateLocalOpenFolder(rawInput) {
  const raw = String(rawInput || '').trim() || DEFAULT_DEST;
  assertSafeLocalString(raw);
  const resolved = path.resolve(raw);

  if (resolved === path.resolve(DEFAULT_DEST) && !fs.existsSync(resolved)) {
    fs.mkdirSync(resolved, { recursive: true });
  }
  if (!fs.existsSync(resolved)) {
    throw new HttpError(404, `Folder does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new HttpError(400, 'Target path must be a directory, not a file');
  }
  return resolved;
}

export function validateLocalPullDest(rawInput) {
  const raw = String(rawInput || '').trim() || DEFAULT_DEST;
  assertSafeLocalString(raw);
  const resolved = path.resolve(raw);
  const resolvedDefault = path.resolve(DEFAULT_DEST);
  const resolvedRoot = path.resolve(ROOT_DIR);

  if (isSameOrInside(resolved, resolvedRoot) && !isSameOrInside(resolved, resolvedDefault)) {
    throw new HttpError(
      400,
      'Cannot pull files directly into the application source directory'
    );
  }

  for (const blocked of getBlockedLocalRoots()) {
    if (isSameOrInside(resolved, blocked)) {
      throw new HttpError(400, `Refusing to write into protected system folder: ${blocked}`);
    }
  }

  if (fs.existsSync(resolved)) {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      throw new HttpError(400, 'Destination path points to an existing file, not a folder');
    }
  }

  return resolved;
}

export function resolveSafeStaticAsset(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (hasControlChars(decoded) || decoded.includes('\\')) return null;
  const resolved = path.resolve(PUBLIC_DIR, '.' + decoded);
  const pubRoot = path.resolve(PUBLIC_DIR);
  if (resolved !== pubRoot && !resolved.startsWith(pubRoot + path.sep)) {
    return null;
  }
  return resolved;
}
