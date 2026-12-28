import { icon } from './icons.js';
import { $, state } from './state.js';
import { apiGet, apiPost } from './api.js';
import { showToast } from './ui.js';

let allLogs = [];
let logsPollTimer = null;

function formatLogTime(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toTimeString().slice(0, 8);
}

export function renderLogs() {
  const listEl = $('logsList');
  if (!listEl) return;

  const levelFilter = $('logLevelSelect').value || 'all';
  const query = ($('logFilterInput').value || '').trim().toLowerCase();

  const filtered = allLogs.filter((entry) => {
    if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
    if (!query) return true;
    const hay = `${entry.source} ${entry.message} ${entry.detail || ''}`.toLowerCase();
    return hay.includes(query);
  });

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No log entries matching the current filter.';
    listEl.replaceChildren(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  // Show newest entries first
  for (let i = filtered.length - 1; i >= 0; i -= 1) {
    const entry = filtered[i];
    const row = document.createElement('div');
    row.className = 'log-row';

    const ts = document.createElement('span');
    ts.className = 'log-ts';
    ts.textContent = formatLogTime(entry.ts);

    const lvl = document.createElement('span');
    const safeLvl =
      entry.level === 'cmd' || entry.level === 'warn' || entry.level === 'error'
        ? entry.level
        : 'info';
    lvl.className = `log-lvl ${safeLvl}`;
    lvl.textContent = safeLvl;

    const src = document.createElement('span');
    src.className = 'log-src';
    src.textContent = entry.source || 'server';

    const body = document.createElement('div');
    body.className = 'log-body';

    const msg = document.createElement('div');
    msg.className = 'log-msg';
    msg.textContent = entry.message || '';
    body.appendChild(msg);

    if (entry.detail) {
      const detail = document.createElement('div');
      detail.className = 'log-detail';
      detail.textContent = entry.detail;
      body.appendChild(detail);
    }

    row.append(ts, lvl, src, body);
    frag.appendChild(row);
  }

  listEl.replaceChildren(frag);
}

export async function fetchLogs() {
  try {
    const data = await apiGet('/api/logs?limit=300');
    allLogs = Array.isArray(data.logs) ? data.logs : [];
    renderLogs();
  } catch (e) {
    const listEl = $('logsList');
    if (listEl) {
      const err = document.createElement('div');
      err.className = 'error-box';
      err.textContent = `Failed to load logs: ${e.message}`;
      listEl.replaceChildren(err);
    }
  }
}

export function startLogsPolling() {
  stopLogsPolling();
  fetchLogs();
  logsPollTimer = setInterval(() => {
    if (state.activeMainTab === 'logs' && $('logAutoRefreshChk').checked) {
      fetchLogs();
    }
  }, 2000);
}

export function stopLogsPolling() {
  if (logsPollTimer) {
    clearInterval(logsPollTimer);
    logsPollTimer = null;
  }
}

export function initLogsEvents() {
  $('logRefreshBtn').innerHTML = `${icon('refresh-cw', 13)}<span>Refresh</span>`;
  $('logClearBtn').innerHTML = `${icon('trash-2', 13)}<span>Clear</span>`;

  $('logLevelSelect').onchange = renderLogs;
  $('logFilterInput').oninput = renderLogs;
  $('logRefreshBtn').onclick = fetchLogs;
  $('logAutoRefreshChk').onchange = () => {
    if ($('logAutoRefreshChk').checked && state.activeMainTab === 'logs') {
      fetchLogs();
    }
  };
  $('logClearBtn').onclick = async () => {
    try {
      await apiPost('/api/logs/clear', {});
      showToast('Logs cleared', 'ok');
      await fetchLogs();
    } catch (e) {
      showToast(e.message, 'err');
    }
  };
}
