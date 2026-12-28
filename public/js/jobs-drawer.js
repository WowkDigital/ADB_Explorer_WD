import { icon } from './icons.js';
import { $, lfState, state } from './state.js';
import {
  apiGet,
  apiPost,
  escapeHtml,
  formatDuration,
  formatPathsPreview,
  formatSpeed,
} from './api.js';
import { confirmAction, showToast } from './ui.js';

const SAFE_JOB_STATUSES = new Set(['running', 'done', 'error']);
const FINISHED_BADGE_TTL_MS = 6_000;

let openRemoteFolderHandler = () => {};
let lastJobsSnapshot = [];
let hideHeaderTimer = null;
let elapsedTickTimer = null;

export function registerOpenRemoteFolderHandler(fn) {
  openRemoteFolderHandler = fn;
}

function computeHintedTotalBytes(paths) {
  let total = 0;
  for (const p of paths) {
    const entry =
      state.entries.find((e) => e.path === p) ||
      lfState.files.find((f) => f.path === p);
    if (!entry) return 0;
    if (entry.type === 'dir') {
      if (Number.isFinite(entry.sizeBytes) && entry.sizeBytes > 0) {
        total += entry.sizeBytes;
      } else {
        return 0;
      }
    } else if (Number.isFinite(entry.size) && entry.size > 0) {
      total += entry.size;
    }
  }
  return total;
}

export async function startPull(paths) {
  if (!paths || paths.length === 0) return;
  const destDir = $('destDirInput').value.trim() || state.defaultDest;

  const hasDir = paths.some((p) => {
    const entry = state.entries.find((e) => e.path === p);
    return entry && entry.type === 'dir';
  });
  if (hasDir || paths.length > 1) {
    const confirmed = await confirmAction({
      title: 'Confirm ADB pull',
      message: `Copy ${paths.length} item(s) to ${destDir}?`,
      details: formatPathsPreview(paths),
      confirmLabel: 'Pull',
    });
    if (!confirmed) return;
  }

  try {
    state.jobsHidden = false;
    const totalBytes = computeHintedTotalBytes(paths);
    await apiPost('/api/pull', { paths, destDir, totalBytes });
    pollJobs();
  } catch (e) {
    showToast(e.message, 'err');
  }
}

export async function openFolder(dirPath) {
  try {
    await apiPost('/api/open-folder', { path: dirPath });
  } catch (e) {
    showToast(e.message, 'err');
  }
}

function stopElapsedTick() {
  if (elapsedTickTimer) {
    clearInterval(elapsedTickTimer);
    elapsedTickTimer = null;
  }
}

function clearHideHeaderTimer() {
  if (hideHeaderTimer) {
    clearTimeout(hideHeaderTimer);
    hideHeaderTimer = null;
  }
}

export function renderHeaderTransfer(jobs) {
  const pill = $('headerTransfer');
  if (!pill) return;

  clearHideHeaderTimer();
  const runningJob = jobs.find((j) => j.status === 'running');
  let target = runningJob || null;

  if (!target && jobs.length > 0) {
    const newest = jobs[0];
    const finishedAtMs = Number(newest.finishedAtMs) || Date.parse(newest.finishedAt || '');
    if (Number.isFinite(finishedAtMs) && Date.now() - finishedAtMs < FINISHED_BADGE_TTL_MS) {
      target = newest;
      const remaining = Math.max(200, FINISHED_BADGE_TTL_MS - (Date.now() - finishedAtMs));
      hideHeaderTimer = setTimeout(() => {
        if (!lastJobsSnapshot.some((j) => j.status === 'running')) {
          pill.style.display = 'none';
        }
      }, remaining);
    }
  }

  if (!target) {
    stopElapsedTick();
    pill.style.display = 'none';
    return;
  }

  const isPush = target.kind === 'push';
  const kindLabel = isPush ? 'Upload' : 'Pull';
  const statusClass = SAFE_JOB_STATUSES.has(target.status) ? target.status : 'error';
  const completed = Number(target.completed) || 0;
  const total = Number(target.total) || 0;
  const pct = Number.isFinite(target.pct) ? Math.min(100, Math.max(0, Math.round(target.pct))) : 0;
  const elapsedSec = Math.floor((Number(target.elapsedMs) || 0) / 1000);
  const etaText =
    statusClass === 'running'
      ? `ETA ${formatDuration(target.etaSeconds)}`
      : statusClass === 'done'
        ? 'Done'
        : 'Failed';

  pill.style.display = 'inline-flex';
  pill.className = `header-transfer ${statusClass}`;
  $('htIcon').innerHTML = icon(isPush ? 'upload' : 'download', 13);
  $('htLabel').textContent = `${kindLabel} ${completed}/${total} (${pct}%)`;
  $('htSpeed').textContent = formatSpeed(target.avgSpeedBps);
  $('htElapsed').textContent = formatDuration(elapsedSec);
  $('htEta').textContent = etaText;
  $('htBarFill').style.width = `${pct}%`;

  if (statusClass === 'running') {
    if (!elapsedTickTimer) {
      const baseMs = Number(target.elapsedMs) || 0;
      const refTime = Date.now();
      elapsedTickTimer = setInterval(() => {
        const running = lastJobsSnapshot.find((j) => j.status === 'running');
        if (!running) {
          stopElapsedTick();
          return;
        }
        const liveSec = Math.floor((baseMs + (Date.now() - refTime)) / 1000);
        $('htElapsed').textContent = formatDuration(liveSec);
      }, 1000);
    }
  } else {
    stopElapsedTick();
  }
}

export function initJobsDrawerEvents() {
  const pill = $('headerTransfer');
  if (pill) {
    pill.onclick = () => {
      state.jobsHidden = !state.jobsHidden;
      renderJobs(lastJobsSnapshot);
    };
  }
}

export async function pollJobs() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  try {
    const data = await apiGet('/api/jobs');
    const jobs = data.jobs || [];
    lastJobsSnapshot = jobs;
    renderHeaderTransfer(jobs);
    renderJobs(jobs);
    if (jobs.some((j) => j.status === 'running')) {
      state.pollTimer = setTimeout(pollJobs, 700);
    }
  } catch {
    // ignore transient errors
  }
}

export function renderJobs(jobs) {
  const drawer = $('drawer');
  const list = $('jobsList');
  if (jobs.length === 0 || state.jobsHidden) {
    drawer.classList.add('hidden');
    return;
  }
  drawer.classList.remove('hidden');
  list.innerHTML = '';

  for (const job of jobs) {
    const card = document.createElement('div');
    card.className = 'job-card';
    const isPush = job.kind === 'push';
    const kindLabel = isPush ? 'Upload' : 'Pull';
    const statusClass = SAFE_JOB_STATUSES.has(job.status) ? job.status : 'error';
    const statusLabel =
      statusClass === 'running' ? (isPush ? 'Uploading...' : 'Copying...') :
      statusClass === 'done' ? 'Done' : 'Error';

    const top = document.createElement('div');
    top.className = 'job-top';
    const left = document.createElement('div');
    const completed = Number(job.completed) || 0;
    const total = Number(job.total) || 0;
    const pct = Number.isFinite(job.pct) ? Math.round(job.pct) : 0;
    const elapsedText = formatDuration(Math.floor((Number(job.elapsedMs) || 0) / 1000));
    const speedText = formatSpeed(job.avgSpeedBps);
    const etaText =
      statusClass === 'running' ? ` · ETA ${formatDuration(job.etaSeconds)}` : '';
    left.innerHTML = `<span class="job-kind">${kindLabel}</span> <span class="job-status ${statusClass}">${statusLabel}</span> <strong>${completed}/${total} (${pct}%)</strong> <span class="job-telemetry">${speedText} · ${elapsedText}${etaText}</span> -&gt; <span style="font-family:var(--mono);color:var(--muted)">${escapeHtml(job.destDir || '')}</span>`;
    top.appendChild(left);

    if (statusClass === 'done') {
      const openBtn = document.createElement('button');
      openBtn.className = 'sm';
      openBtn.innerHTML = `${icon('folder-open', 13)}<span>Open folder</span>`;
      openBtn.onclick = () => {
        if (isPush) openRemoteFolderHandler(job.destDir);
        else openFolder(job.destDir);
      };
      top.appendChild(openBtn);
    }

    const line = document.createElement('div');
    line.className = 'job-line';
    line.textContent = job.current
      ? `${job.current} - ${job.lastLine || ''}`
      : (job.lastLine || '');

    card.append(top, line);
    list.appendChild(card);
  }
}
