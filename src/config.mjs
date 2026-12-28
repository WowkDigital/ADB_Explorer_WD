import fs from 'node:fs';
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
export const THUMB_CACHE_DIR = path.join(ROOT_DIR, '.thumb-cache');
export const UPLOAD_STAGING_DIR = path.join(ROOT_DIR, '.upload-staging');
export const THUMB_WORKER_SCRIPT = path.join(ROOT_DIR, 'thumb_worker.py');
export const DB_PATH = path.join(ROOT_DIR, 'adb-explorer.db');
export const PYTHON_BIN = process.env.PYTHON_BIN || 'python';

export const DIR_CACHE_TTL_MS = 15_000;
export const THUMB_WORKERS = 4;
export const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_UPLOAD_FILE_BYTES = 16 * 1024 * 1024 * 1024; // 16 GB per file
export const DEFAULT_TEXT_PREVIEW_MAX_BYTES = 512 * 1024;
export const MAX_TEXT_PREVIEW_BYTES = 4 * 1024 * 1024;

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

export const ADB = resolveAdbPath();
fs.mkdirSync(THUMB_CACHE_DIR, { recursive: true });
fs.rmSync(UPLOAD_STAGING_DIR, { recursive: true, force: true });
fs.mkdirSync(UPLOAD_STAGING_DIR, { recursive: true });
