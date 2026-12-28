import { spawn } from 'node:child_process';
import { ADB } from './config.mjs';

export const jobs = [];
let nextJobId = 1;

export function createPullJob(paths, destDir) {
  const job = {
    id: String(nextJobId++),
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
  };
  jobs.unshift(job);
  if (jobs.length > 20) jobs.length = 20;
  runPullJob(job);
  return job;
}

function runPullJob(job) {
  (async () => {
    try {
      for (const remotePath of job.paths) {
        job.current = remotePath;
        job.lastLine = `Preparing: ${remotePath}`;

        await new Promise((resolve, reject) => {
          const proc = spawn(ADB, ['pull', '-a', remotePath, job.destDir], {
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
    } catch (err) {
      job.status = 'error';
      job.error = err.message || String(err);
      job.finishedAt = new Date().toISOString();
      job.lastLine = job.error;
    }
  })();
}
