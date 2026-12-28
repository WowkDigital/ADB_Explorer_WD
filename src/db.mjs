import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH } from './config.mjs';
import { normalizeRemotePath } from './security.mjs';

export const db = new DatabaseSync(DB_PATH);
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

export const stmtGetFolderSize = db.prepare(
  'SELECT path, size_bytes, size_human, updated_at FROM folder_sizes WHERE path = ?'
);

export const stmtUpsertFolderSize = db.prepare(`
  INSERT INTO folder_sizes (path, size_bytes, size_human, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(path) DO UPDATE SET
    size_bytes = excluded.size_bytes,
    size_human = excluded.size_human,
    updated_at = excluded.updated_at
`);

export const stmtDeleteFolderSize = db.prepare('DELETE FROM folder_sizes WHERE path = ?');

export const stmtGetThumb = db.prepare(
  'SELECT cache_key, webp_path, source FROM thumbs WHERE cache_key = ?'
);

export const stmtUpsertThumb = db.prepare(`
  INSERT INTO thumbs (cache_key, remote_path, file_size, mtime, webp_path, source, created_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(cache_key) DO UPDATE SET
    webp_path = excluded.webp_path,
    source = excluded.source,
    created_at = excluded.created_at
`);

export function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function attachCachedFolderSizes(entries) {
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

export const dirCache = new Map();
export const folderCountCache = new Map();

export function invalidateDirCache(dirPath) {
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

export function invalidateFolderSizeTree(targetPath) {
  const norm = normalizeRemotePath(targetPath);
  stmtDeleteFolderSize.run(norm);
  const parent = path.posix.dirname(norm);
  if (parent && parent !== norm) {
    stmtDeleteFolderSize.run(parent);
  }
}
