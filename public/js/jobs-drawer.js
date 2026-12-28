import { icon } from './icons.js';
import { $, state } from './state.js';
import { apiGet, apiPost, escapeHtml, formatPathsPreview } from './api.js';
import { confirmAction, showToast } from './ui.js';

const SAFE_JOB_STATUSES = new Set(['running', 'done', 'error']);
let openRemoteFolderHandler = () => {};

export function registerOpenRemoteFolderHandler(fn) {
  openRemoteFolderHandler = fn;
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
    await apiPost('/api/pull', { paths, destDir });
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

export async function pollJobs() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  try {
    const data = await apiGet('/api/jobs');
    const jobs = data.jobs || [];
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
    left.innerHTML = `<span class="job-kind">${kindLabel}</span> <span class="job-status ${statusClass}">${statusLabel}</span> <strong>${completed}/${total}</strong> -&gt; <span style="font-family:var(--mono);color:var(--muted)">${escapeHtml(job.destDir || '')}</span>`;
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
