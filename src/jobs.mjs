import { spawn } from 'node:child_process';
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

export function createUploadJob(destDir, total) {
  const safeTotal = Math.max(1, Number(total) || 1);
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
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
  });
}

export function finalizeUploadJob(job, errorMessage = null) {
  if (!job) return;
  if (errorMessage) {
    job.status = 'error';
    job.error = errorMessage;
    job.current = '';
    job.lastLine = errorMessage;
    job.finishedAt = new Date().toISOString();
    addLog('error', 'upload', `Upload job #${job.id} failed`, errorMessage);
    return;
  }
  if (job.status === 'running') {
    job.status = 'done';
    job.current = '';
    job.finishedAt = new Date().toISOString();
    job.lastLine = `Uploaded ${job.completed}/${job.total}`;
    addLog('info', 'upload', `Upload job #${job.id} finished: ${job.completed}/${job.total}`, job.destDir);
  }
}

export function runAdbPushFile(localFilePath, remoteFilePath, onProgressLine) {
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

export function createPullJob(paths, destDir) {
  const targetSerialArgs = getDeviceSelectArgs();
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
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
  });
  runPullJob(job, targetSerialArgs);
  return job;
}

function runPullJob(job, deviceArgs) {
  (async () => {
    try {
      for (const remotePath of job.paths) {
        job.current = remotePath;
        job.lastLine = `Preparing: ${remotePath}`;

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

        job.completed += 1;
      }

      job.status = 'done';
      job.current = '';
      job.finishedAt = new Date().toISOString();
      if (!job.lastLine || job.lastLine.startsWith('Preparing:')) {
        job.lastLine = `Pulled ${job.completed}/${job.total}`;
      }
      addLog('info', 'pull', `Pull job #${job.id} finished: ${job.completed}/${job.total}`, job.destDir);
    } catch (err) {
      job.status = 'error';
      job.error = err.message || String(err);
      job.finishedAt = new Date().toISOString();
      job.lastLine = job.error;
      addLog('error', 'pull', `Pull job #${job.id} failed`, job.error);
    }
  })();
}
