import fs from 'node:fs';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { ADB, PYTHON_BIN, THUMB_WORKERS, THUMB_WORKER_SCRIPT } from './config.mjs';
import { SANDBOX_FILE_HEADERS } from './security.mjs';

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

export const thumbPool = new ThumbWorkerPool(THUMB_WORKERS);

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
