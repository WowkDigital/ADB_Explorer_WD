import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const HOST = '127.0.0.1';
export const PORT = Number(process.env.PORT || 4321);
export const DEFAULT_DEST = path.join(ROOT_DIR, 'downloads');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const PUBLIC_INDEX = path.join(PUBLIC_DIR, 'index.html');
export const VENDOR_DIR = path.join(ROOT_DIR, 'vendor');
export const THUMB_CACHE_DIR = path.join(ROOT_DIR, '.thumb-cache');
export const UPLOAD_STAGING_DIR = path.join(ROOT_DIR, '.upload-staging');
export const DB_PATH = path.join(ROOT_DIR, 'adb-explorer.db');

export const DIR_CACHE_TTL_MS = 15_000;
export const THUMB_CONCURRENCY = 4;
export const MAX_THUMB_SOURCE_BYTES = 64 * 1024 * 1024;
export const MAX_THUMB_PIXELS = 80_000_000;
export const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_FILE_BYTES = 16 * 1024 * 1024 * 1024; // 16 GB per file
export const DEFAULT_TEXT_PREVIEW_MAX_BYTES = 512 * 1024;
export const MAX_TEXT_PREVIEW_BYTES = 4 * 1024 * 1024;

export function getBundledAdbDir(platform = process.platform) {
  return path.join(VENDOR_DIR, `platform-tools-${platform}`);
}

export function getBundledAdbPath(platform = process.platform) {
  const bin = platform === 'win32' ? 'adb.exe' : 'adb';
  return path.join(getBundledAdbDir(platform), bin);
}

function getCommonSdkAdbCandidates() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    return [
      process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe')
        : null,
      'C:\\platform-tools\\adb.exe',
    ].filter(Boolean);
  }
  if (process.platform === 'darwin') {
    return [
      path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
      '/opt/homebrew/bin/adb',
      '/usr/local/bin/adb',
    ];
  }
  return [
    path.join(home, 'Android', 'Sdk', 'platform-tools', 'adb'),
    '/usr/bin/adb',
    '/usr/local/bin/adb',
  ];
}

export function resolveAdbInfo() {
  if (process.env.ADB_PATH && fs.existsSync(process.env.ADB_PATH)) {
    return { path: process.env.ADB_PATH, source: 'env' };
  }

  const bundled = getBundledAdbPath();
  if (fs.existsSync(bundled)) {
    return { path: bundled, source: 'bundled' };
  }

  for (const candidate of getCommonSdkAdbCandidates()) {
    if (fs.existsSync(candidate)) {
      return { path: candidate, source: 'sdk' };
    }
  }

  return {
    path: process.platform === 'win32' ? 'adb.exe' : 'adb',
    source: 'path',
  };
}

let activeAdbInfo = resolveAdbInfo();

export function getAdbPath() {
  return activeAdbInfo.path;
}

export function getAdbSource() {
  return activeAdbInfo.source;
}

export function setAdbConfig(newPath, source = 'bundled') {
  activeAdbInfo = { path: newPath, source };
}

fs.mkdirSync(THUMB_CACHE_DIR, { recursive: true });
fs.rmSync(UPLOAD_STAGING_DIR, { recursive: true, force: true });
fs.mkdirSync(UPLOAD_STAGING_DIR, { recursive: true });
