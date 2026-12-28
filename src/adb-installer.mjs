import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  UPLOAD_STAGING_DIR,
  getAdbPath,
  getAdbSource,
  getBundledAdbDir,
  getBundledAdbPath,
  setAdbConfig,
} from './config.mjs';

const PLATFORM_TOOLS_ZIPS = {
  win32: 'platform-tools-latest-windows.zip',
  darwin: 'platform-tools-latest-darwin.zip',
  linux: 'platform-tools-latest-linux.zip',
};

function runExecFile(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: opts.timeout ?? 60_000,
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

export async function checkAdbStatus() {
  const adbPath = getAdbPath();
  const source = getAdbSource();
  try {
    const { stdout } = await runExecFile(adbPath, ['version'], { timeout: 8_000 });
    const firstLine = (stdout || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || 'ADB available';
    return {
      available: true,
      version: firstLine,
      path: adbPath,
      source,
    };
  } catch (err) {
    return {
      available: false,
      version: null,
      path: adbPath,
      source,
      error: err?.stderr?.trim() || err?.message || 'ADB executable not found',
    };
  }
}

async function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    try {
      await runExecFile('tar', ['-xf', zipPath, '-C', destDir], { timeout: 120_000 });
      return;
    } catch {
      const escapedZip = zipPath.replace(/'/g, "''");
      const escapedDest = destDir.replace(/'/g, "''");
      await runExecFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Expand-Archive -Path '${escapedZip}' -DestinationPath '${escapedDest}' -Force`,
        ],
        { timeout: 120_000 }
      );
      return;
    }
  }
  await runExecFile('unzip', ['-oq', zipPath, '-d', destDir], { timeout: 120_000 });
}

export async function installPlatformTools() {
  const zipName = PLATFORM_TOOLS_ZIPS[process.platform];
  if (!zipName) {
    throw new Error(`Unsupported platform for automatic ADB install: ${process.platform}`);
  }

  const downloadUrl = `https://dl.google.com/android/repository/${zipName}`;
  const targetDir = getBundledAdbDir();
  const tempZip = path.join(UPLOAD_STAGING_DIR, `platform-tools-${crypto.randomUUID()}.zip`);
  const extractTempDir = path.join(UPLOAD_STAGING_DIR, `pt-extract-${crypto.randomUUID()}`);

  fs.mkdirSync(UPLOAD_STAGING_DIR, { recursive: true });

  try {
    const res = await fetch(downloadUrl, { redirect: 'follow' });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download Platform-Tools (HTTP ${res.status})`);
    }

    const out = fs.createWriteStream(tempZip);
    await pipeline(Readable.fromWeb(res.body), out);

    await extractZip(tempZip, extractTempDir);

    const nestedDir = path.join(extractTempDir, 'platform-tools');
    const sourceDir = fs.existsSync(nestedDir) ? nestedDir : extractTempDir;

    fs.mkdirSync(targetDir, { recursive: true });
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      const srcPath = path.join(sourceDir, entry.name);
      const dstPath = path.join(targetDir, entry.name);
      fs.rmSync(dstPath, { recursive: true, force: true });
      fs.cpSync(srcPath, dstPath, { recursive: true });
    }

    const adbBin = getBundledAdbPath();
    if (process.platform !== 'win32' && fs.existsSync(adbBin)) {
      fs.chmodSync(adbBin, 0o755);
    }

    setAdbConfig(adbBin, 'bundled');
    return await checkAdbStatus();
  } finally {
    fs.rmSync(tempZip, { force: true });
    fs.rmSync(extractTempDir, { recursive: true, force: true });
  }
}
