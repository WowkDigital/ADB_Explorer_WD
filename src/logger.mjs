const MAX_LOGS = 500;
const entries = [];
let nextId = 1;

export function addLog(level, source, message, detail = '') {
  const safeLevel =
    level === 'cmd' || level === 'warn' || level === 'error' ? level : 'info';
  const entry = {
    id: nextId++,
    ts: new Date().toISOString(),
    level: safeLevel,
    source: String(source || 'server'),
    message: String(message || ''),
    detail: detail ? String(detail).slice(0, 2000) : '',
  };
  entries.push(entry);
  if (entries.length > MAX_LOGS) {
    entries.splice(0, entries.length - MAX_LOGS);
  }
  return entry;
}

export function getLogs({ sinceId = 0, level = 'all', limit = 250 } = {}) {
  const minId = Number.isFinite(sinceId) ? sinceId : 0;
  const maxItems = Number.isFinite(limit) ? Math.min(500, Math.max(1, Math.round(limit))) : 250;
  const levelFilter = String(level || 'all').toLowerCase();

  let list = entries;
  if (minId > 0) {
    list = list.filter((e) => e.id > minId);
  }
  if (levelFilter && levelFilter !== 'all') {
    list = list.filter((e) => e.level === levelFilter);
  }

  // Return newest last (or sliced from end)
  const sliced = list.length > maxItems ? list.slice(list.length - maxItems) : list;
  return {
    logs: sliced,
    total: entries.length,
  };
}

export function clearLogs() {
  entries.length = 0;
  addLog('info', 'server', 'Logs cleared');
}
