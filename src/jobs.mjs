import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { getAdbPath } from './config.mjs';
import { getDeviceSelectArgs } from './adb.mjs';
import { addLog } from './logger.mjs';

export const jobs = [];
let nextJobId = 1;

function recordJob(job) {
  jobs.unshift(job);
  if (jobs.length > 20) jobs.length = 20;
  return job;
}

export function findJob(jobId) {
  if (!jobId) return null;
  return jobs.find((j) => j.id === String(jobId)) || null;
}

function shQuoteLocal(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function parseAdbProgressPct(line) {
  const m = String(line || '').match(/\[\s*(\d{1,3})%\]/);
  if (!m) return null;
  const pct = Number(m[1]);
  if (!Number.isFinite(pct)) return null;
  return Math.min(100, Math.max(0, pct));
}

export function parseAdbSummaryBytes(line) {
  const m = String(line || '').match(/\((\d+)\s+bytes\s+in\s+[\d.]+s\)/i);
  if (!m) return null;
  const bytes = Number(m[1]);
  return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}

export function serializeJob(job) {
  const now = Date.now();
  const startedAtMs = job.startedAtMs || now;
  const endMs = job.finishedAtMs || now;
  const elapsedMs = Math.max(0, endMs - startedAtMs);

  let transferredBytes = Math.max(
    0,
    (Number(job.completedBytes) || 0) + (Number(job.currentFileTransferred) || 0)
  );
  let totalBytes = Math.max(0, Number(job.totalBytes) || 0);

  if (job.status === 'done') {
    if (totalBytes > 0 && transferredBytes === 0) {
      transferredBytes = totalBytes;
    } else if (transferredBytes > totalBytes) {
      totalBytes = transferredBytes;
    } else if (totalBytes > 0 && transferredBytes > totalBytes) {
      transferredBytes = totalBytes;
    }
  }

  const avgSpeedBps =
    elapsedMs >= 200 && transferredBytes > 0
      ? Math.round(transferredBytes / (elapsedMs / 1000))
      : 0;

  let pct = 0;
  if (job.status === 'done') {
    pct = 100;
  } else if (totalBytes > 0) {
    pct = Math.min(99, Math.max(0, Math.round((transferredBytes / totalBytes) * 100)));
  } else if (job.total > 0) {
    pct = Math.min(99, Math.max(0, Math.round((job.completed / job.total) * 100)));
  }

  let etaSeconds = null;
  if (job.status === 'done') {
    etaSeconds = 0;
  } else if (job.status === 'running') {
    if (totalBytes > transferredBytes && avgSpeedBps > 0) {
      etaSeconds = Math.ceil((totalBytes - transferredBytes) / avgSpeedBps);
    } else if (job.completed > 0 && job.total > job.completed && elapsedMs > 500) {
      const perItemMs = elapsedMs / job.completed;
      etaSeconds = Math.ceil(((job.total - job.completed) * perItemMs) / 1000);
    }
  }

  return {
    ...job,
    elapsedMs,
    transferredBytes,
    totalBytes,
    avgSpeedBps,
    pct,
    etaSeconds,
  };
}

export function createUploadJob(destDir, total, totalBytes = 0) {
  const safeTotal = Math.max(1, Number(total) || 1);
  const now = Date.now();
  addLog('info', 'upload', `Upload job started (${safeTotal} item(s))`, destDir);
  return recordJob({
    id: String(nextJobId++),
    kind: 'push',
    status: 'running',
    destDir,
    paths: [],
    total: safeTotal,
    completed: 0,
    current: '',
    lastLine: 'Starting upload...',
    startedAt: new Date(now).toISOString(),
    startedAtMs: now,
    finishedAt: null,
    finishedAtMs: null,
    totalBytes: Math.max(0, Number(totalBytes) || 0),
    completedBytes: 0,
    currentFileBytes: 0,
    currentFileTransferred: 0,
    error: null,
  });
}

export function finalizeUploadJob(job, errorMessage = null) {
  if (!job) return;
  const now = Date.now();
  job.currentFileTransferred = 0;
  job.currentFileBytes = 0;
  if (errorMessage) {
    job.status = 'error';
    job.error = errorMessage;
    job.current = '';
    job.lastLine = errorMessage;
    job.finishedAt = new Date(now).toISOString();
    job.finishedAtMs = now;
    addLog('error', 'upload', `Upload job #${job.id} failed`, errorMessage);
    return;
  }
  if (job.status === 'running') {
    job.status = 'done';
    job.current = '';
    job.finishedAt = new Date(now).toISOString();
    job.finishedAtMs = now;
    if (job.completedBytes > job.totalBytes) {
      job.totalBytes = job.completedBytes;
    }
    job.lastLine = `Uploaded ${job.completed}/${job.total}`;
    addLog('info', 'upload', `Upload job #${job.id} finished: ${job.completed}/${job.total}`, job.destDir);
  }
}

export function runAdbPushFile(localFilePath, remoteFilePath, onProgressLine, onProgressPct) {
  return new Promise((resolve, reject) => {
    const args = [...getDeviceSelectArgs(), 'push', localFilePath, remoteFilePath];
    const proc = spawn(getAdbPath(), args, {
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
      for (const line of lines) {
        const pct = parseAdbProgressPct(line);
        if (pct !== null && onProgressPct) {
          onProgressPct(pct);
        }
      }
      if (lines.length > 0 && onProgressLine) {
        onProgressLine(lines[lines.length - 1]);
      }
    };

    proc.stdout.on('data', (c) => handleChunk(c, false));
    proc.stderr.on('data', (c) => handleChunk(c, true));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const msg = stderrBuf.trim() || `adb push exited with code ${code}`;
        reject(new Error(msg));
      }
    });
  });
}

function estimateRemoteTotalBytes(paths, deviceArgs) {
  return new Promise((resolve) => {
    const quoted = paths.map(shQuoteLocal).join(' ');
    if (quoted.length > 8_000) {
      resolve(0);
      return;
    }
    execFile(
      getAdbPath(),
      [...deviceArgs, 'shell', `du -sk -- ${quoted} 2>/dev/null; true`],
      { encoding: 'utf8', windowsHide: true, timeout: 15_000 },
      (err, stdout) => {
        if (err && !stdout) {
          resolve(0);
          return;
        }
        let sumKb = 0;
        for (const rawLine of String(stdout || '').split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          const kb = Number(line.split(/\s+/)[0]);
          if (Number.isFinite(kb) && kb > 0) sumKb += kb;
        }
        resolve(sumKb * 1024);
      }
    );
  });
}

export function createPullJob(paths, destDir, hintedTotalBytes = 0) {
  const targetSerialArgs = getDeviceSelectArgs();
  const now = Date.now();
  addLog('info', 'pull', `Pull job started (${paths.length} item(s))`, destDir);
  const job = recordJob({
    id: String(nextJobId++),
    kind: 'pull',
    status: 'running',
    destDir,
    paths,
    total: paths.length,
    completed: 0,
    current: '',
    lastLine: 'Starting...',
    startedAt: new Date(now).toISOString(),
    startedAtMs: now,
    finishedAt: null,
    finishedAtMs: null,
    totalBytes: Math.max(0, Number(hintedTotalBytes) || 0),
    completedBytes: 0,
    currentFileBytes: 0,
    currentFileTransferred: 0,
    error: null,
  });
  runPullJob(job, targetSerialArgs);
  return job;
}

function runPullJob(job, deviceArgs) {
  (async () => {
    try {
      if (job.totalBytes <= 0) {
        const estimated = await estimateRemoteTotalBytes(job.paths, deviceArgs);
        if (estimated > 0) {
          job.totalBytes = estimated;
        }
      }

      for (const remotePath of job.paths) {
        job.current = remotePath;
        job.lastLine = `Preparing: ${remotePath}`;
        job.currentFileTransferred = 0;

        const localTarget = path.join(job.destDir, path.posix.basename(remotePath));
        let lastSummaryBytes = null;

        const statTimer = setInterval(() => {
          fs.stat(localTarget, (err, stat) => {
            if (!err && stat && stat.isFile()) {
              job.currentFileTransferred = stat.size;
            }
          });
        }, 400);

        try {
          await new Promise((resolve, reject) => {
            const proc = spawn(getAdbPath(), [...deviceArgs, 'pull', '-a', remotePath, job.destDir], {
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
              for (const line of lines) {
                const parsedBytes = parseAdbSummaryBytes(line);
                if (parsedBytes !== null) {
                  lastSummaryBytes = parsedBytes;
                }
              }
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
        } finally {
          clearInterval(statTimer);
        }

        let pulledBytes = lastSummaryBytes;
        if (pulledBytes === null) {
          try {
            const st = fs.statSync(localTarget);
            if (st.isFile()) pulledBytes = st.size;
          } catch {
            pulledBytes = job.currentFileTransferred || 0;
          }
        }
        job.completedBytes += Math.max(0, pulledBytes || 0);
        job.currentFileTransferred = 0;
        job.completed += 1;
      }

      const doneAt = Date.now();
      job.status = 'done';
      job.current = '';
      job.finishedAt = new Date(doneAt).toISOString();
      job.finishedAtMs = doneAt;
      if (job.completedBytes > job.totalBytes) {
        job.totalBytes = job.completedBytes;
      }
      if (!job.lastLine || job.lastLine.startsWith('Preparing:')) {
        job.lastLine = `Pulled ${job.completed}/${job.total}`;
      }
      addLog('info', 'pull', `Pull job #${job.id} finished: ${job.completed}/${job.total}`, job.destDir);
    } catch (err) {
      const errAt = Date.now();
      job.currentFileTransferred = 0;
      job.status = 'error';
      job.error = err.message || String(err);
      job.finishedAt = new Date(errAt).toISOString();
      job.finishedAtMs = errAt;
      job.lastLine = job.error;
      addLog('error', 'pull', `Pull job #${job.id} failed`, job.error);
    }
  })();
}
