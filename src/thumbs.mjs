import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  MAX_THUMB_PIXELS,
  MAX_THUMB_SOURCE_BYTES,
  THUMB_CONCURRENCY,
  getAdbPath,
} from './config.mjs';
import { getDeviceSelectArgs } from './adb.mjs';
import { SANDBOX_FILE_HEADERS } from './security.mjs';

let sharpMod = null;
try {
  const loaded = await import('sharp');
  sharpMod = loaded.default || loaded;
} catch {
  sharpMod = null;
}

export function getThumbEngineName() {
  return sharpMod ? 'sharp' : 'exif-only';
}

function readAdbHead(remotePath, maxBytes, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const args = [...getDeviceSelectArgs(), 'exec-out', 'head', '-c', String(maxBytes), remotePath];
    const proc = spawn(getAdbPath(), args, { windowsHide: true });
    const chunks = [];
    let total = 0;
    let stderrBuf = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        proc.kill();
      } catch {
        // ignore
      }
      reject(new Error('ADB thumbnail read timed out'));
    }, timeoutMs);

    proc.stdout.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const remaining = maxBytes - (total - chunk.length);
        if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
        try {
          proc.kill();
        } catch {
          // ignore
        }
        return;
      }
      chunks.push(chunk);
    });

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(err);
    });

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const buf = Buffer.concat(chunks);
      if (buf.length === 0 && code !== 0) {
        reject(new Error(stderrBuf.trim() || `adb exec-out exited with code ${code}`));
        return;
      }
      resolve(buf);
    });
  });
}

function parseExifOrientation(buf) {
  if (!buf || buf.length < 16) return 1;
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return 1;

  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) break;
    const marker = buf[offset + 1];
    if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
    const segLen = buf.readUInt16BE(offset + 2);
    if (segLen < 2) break;

    if (marker === 0xe1 && offset + 10 <= buf.length) {
      const exifHeader = buf.subarray(offset + 4, offset + 10).toString('ascii');
      if (exifHeader === 'Exif\0\0') {
        const tiffStart = offset + 10;
        if (tiffStart + 8 > buf.length) return 1;
        const endian = buf.subarray(tiffStart, tiffStart + 2).toString('ascii');
        const le = endian === 'II';
        if (!le && endian !== 'MM') return 1;

        const readU16 = (pos) => (le ? buf.readUInt16LE(pos) : buf.readUInt16BE(pos));
        const readU32 = (pos) => (le ? buf.readUInt32LE(pos) : buf.readUInt32BE(pos));

        if (readU16(tiffStart + 2) !== 0x002a) return 1;
        const ifdOffset = readU32(tiffStart + 4);
        const ifdStart = tiffStart + ifdOffset;
        if (ifdStart + 2 > buf.length) return 1;

        const entryCount = readU16(ifdStart);
        for (let i = 0; i < entryCount; i += 1) {
          const entryPos = ifdStart + 2 + i * 12;
          if (entryPos + 12 > buf.length) break;
          const tag = readU16(entryPos);
          if (tag === 0x0112) {
            const val = readU16(entryPos + 8);
            if (val >= 1 && val <= 8) return val;
            return 1;
          }
        }
        return 1;
      }
    }

    offset += 2 + segLen;
  }
  return 1;
}

function extractEmbeddedExifThumb(buf) {
  if (!buf || buf.length < 64) return null;
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;

  const soi = Buffer.from([0xff, 0xd8]);
  const eoi = Buffer.from([0xff, 0xd9]);
  const start = buf.indexOf(soi, 2);
  if (start === -1) return null;
  const end = buf.indexOf(eoi, start + 2);
  if (end === -1) return null;

  const slice = buf.subarray(start, end + 2);
  if (slice.length <= 256) return null;
  return slice;
}

// Sharp rotate() is clockwise (unlike Pillow CCW)
function applyExifOrientationSharp(pipeline, orientation) {
  switch (orientation) {
    case 2:
      return pipeline.flop();
    case 3:
      return pipeline.rotate(180);
    case 4:
      return pipeline.flip();
    case 5:
      return pipeline.rotate(90).flop();
    case 6:
      return pipeline.rotate(90);
    case 7:
      return pipeline.rotate(270).flop();
    case 8:
      return pipeline.rotate(270);
    default:
      return pipeline;
  }
}

function writeFileAtomic(outPath, dataBuffer) {
  const dir = path.dirname(outPath);
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${outPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, dataBuffer);
    fs.renameSync(tmpPath, outPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

class ThumbPool {
  constructor(concurrency) {
    this.concurrency = concurrency;
    this.active = 0;
    this.queue = [];
    this.inflight = new Map();
  }

  enqueue(fn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fn, resolve, reject });
      this.drain();
    });
  }

  drain() {
    while (this.active < this.concurrency && this.queue.length > 0) {
      const task = this.queue.shift();
      this.active += 1;
      Promise.resolve()
        .then(task.fn)
        .then(task.resolve, task.reject)
        .finally(() => {
          this.active -= 1;
          this.drain();
        });
    }
  }

  async generate(remotePath, outPath, maxSize = 360) {
    const ext = path.posix.extname(remotePath).toLowerCase();

    if (ext === '.jpg' || ext === '.jpeg') {
      try {
        const head = await readAdbHead(remotePath, 131_072, 15_000);
        const thumbBuf = extractEmbeddedExifThumb(head);
        if (thumbBuf) {
          if (!sharpMod) {
            return { source: 'raw-exif', contentType: 'image/jpeg', buffer: thumbBuf };
          }
          const orientation = parseExifOrientation(head);
          const meta = await sharpMod(thumbBuf, { limitInputPixels: MAX_THUMB_PIXELS }).metadata();
          if (Math.max(meta.width || 0, meta.height || 0) >= 120) {
            let pipe = sharpMod(thumbBuf, { limitInputPixels: MAX_THUMB_PIXELS });
            pipe = applyExifOrientationSharp(pipe, orientation);
            const webpBuf = await pipe
              .flatten({ background: { r: 15, g: 17, b: 23 } })
              .resize(maxSize, maxSize, { fit: 'inside', withoutEnlargement: true })
              .webp({ quality: 78 })
              .toBuffer();
            writeFileAtomic(outPath, webpBuf);
            return { source: 'sharp-exif', contentType: 'image/webp' };
          }
        }
      } catch {
        // Fall through to full image path
      }
    }

    if (!sharpMod) {
      throw new Error('sharp is not installed; cannot generate full thumbnail');
    }

    const limit = MAX_THUMB_SOURCE_BYTES + 1;
    const data = await readAdbHead(remotePath, limit, 45_000);
    if (!data || data.length === 0) {
      throw new Error('Empty image data');
    }
    if (data.length > MAX_THUMB_SOURCE_BYTES) {
      throw new Error('Image exceeds maximum thumbnail source size (64 MB)');
    }

    const webpBuf = await sharpMod(data, { limitInputPixels: MAX_THUMB_PIXELS })
      .rotate()
      .flatten({ background: { r: 15, g: 17, b: 23 } })
      .resize(maxSize, maxSize, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer();

    writeFileAtomic(outPath, webpBuf);
    return { source: 'sharp-full', contentType: 'image/webp' };
  }

  request(cacheKey, remotePath, outPath, maxSize = 360) {
    const existing = this.inflight.get(cacheKey);
    if (existing) return existing;

    const promise = this.enqueue(() => this.generate(remotePath, outPath, maxSize)).finally(() => {
      this.inflight.delete(cacheKey);
    });

    this.inflight.set(cacheKey, promise);
    return promise;
  }
}

export const thumbPool = new ThumbPool(THUMB_CONCURRENCY);

export function streamCachedWebp(res, filePath, source) {
  const headers = {
    ...SANDBOX_FILE_HEADERS,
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
