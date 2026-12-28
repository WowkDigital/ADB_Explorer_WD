const csrfMeta = document.querySelector('meta[name="csrf-token"]');
export const CSRF_TOKEN = csrfMeta ? csrfMeta.getAttribute('content') || '' : '';

export async function apiGet(url) {
  const res = await fetch(url, {
    method: 'GET',
    credentials: 'same-origin',
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export async function apiPost(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': CSRF_TOKEN,
    },
    body: JSON.stringify(payload ?? {}),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function thumbUrl(entry) {
  const q = new URLSearchParams({
    path: entry.path,
    size: String(entry.size || 0),
    mtime: entry.mtime || '',
  });
  return `/api/thumb?${q}`;
}

export function formatPathsPreview(paths) {
  const maxShown = 8;
  const names = paths.slice(0, maxShown);
  if (paths.length > maxShown) {
    names.push(`... and ${paths.length - maxShown} more`);
  }
  return names.join('\n');
}
