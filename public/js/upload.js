import { icon } from './icons.js';
import { $, state } from './state.js';
import { CSRF_TOKEN, apiPost, escapeHtml, formatBytes } from './api.js';
import { confirmAction, showToast } from './ui.js';
import { pollJobs } from './jobs-drawer.js';

let onUploadedCallback = async () => {};

export function registerUploadCompleteHandler(fn) {
  onUploadedCallback = fn;
}

export function isExternalFileDrag(ev) {
  if (state.draggingPaths.length > 0) return false;
  const types = ev.dataTransfer ? Array.from(ev.dataTransfer.types || []) : [];
  return types.includes('Files');
}

export function hideUploadDropOverlay() {
  const overlay = $('uploadDropOverlay');
  if (overlay) overlay.classList.remove('show');
}

function showUploadDropOverlay(destDir) {
  const overlay = $('uploadDropOverlay');
  if (!overlay) return;
  overlay.innerHTML = `${icon('upload', 18)}<span>Drop files or folders to upload to <code>${escapeHtml(destDir)}</code></span>`;
  overlay.classList.add('show');
}

function readDirectoryEntriesAll(reader) {
  return new Promise((resolve, reject) => {
    const all = [];
    const step = () => {
      reader.readEntries(
        (batch) => {
          if (!batch || batch.length === 0) {
            resolve(all);
          } else {
            all.push(...batch);
            step();
          }
        },
        (err) => reject(err)
      );
    };
    step();
  });
}

async function traverseWebkitEntry(entry, prefix = '') {
  if (!entry) return [];
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    return [{ file, relPath }];
  }
  if (entry.isDirectory) {
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const reader = entry.createReader();
    const children = await readDirectoryEntriesAll(reader);
    const out = [];
    for (const child of children) {
      const sub = await traverseWebkitEntry(child, nextPrefix);
      out.push(...sub);
    }
    return out;
  }
  return [];
}

export async function extractDroppedFiles(dataTransfer) {
  if (!dataTransfer) return [];
  // Snapshot synchronously before any await (Chrome clears DataTransfer after event tick)
  const rawFiles = Array.from(dataTransfer.files || []);
  const webkitEntries = Array.from(dataTransfer.items || [])
    .filter((it) => it.kind === 'file' && typeof it.webkitGetAsEntry === 'function')
    .map((it) => it.webkitGetAsEntry())
    .filter(Boolean);

  if (webkitEntries.length > 0) {
    try {
      const collected = [];
      for (const entry of webkitEntries) {
        const sub = await traverseWebkitEntry(entry, '');
        collected.push(...sub);
      }
      if (collected.length > 0) return collected;
    } catch {
      // Fallback to rawFiles below
    }
  }

  return rawFiles.map((file) => ({
    file,
    relPath: file.webkitRelativePath || file.name,
  }));
}

function formatUploadPreview(items) {
  const maxShown = 8;
  const lines = items
    .slice(0, maxShown)
    .map((it) => `${it.relPath} (${formatBytes(it.file.size)})`);
  if (items.length > maxShown) {
    lines.push(`... and ${items.length - maxShown} more`);
  }
  return lines.join('\n');
}

export async function uploadFileEntries(items, destDir) {
  const valid = (items || []).filter((it) => it && it.file && it.relPath);
  if (valid.length === 0) return false;

  const totalBytes = valid.reduce((sum, it) => sum + (Number(it.file.size) || 0), 0);
  let overwriteNote = '';
  if (destDir === state.currentPath && state.entries.length > 0) {
    const existingNames = new Set(state.entries.map((e) => e.name));
    const hasCollision = valid.some((it) => existingNames.has(it.relPath.split('/')[0]));
    if (hasCollision) {
      overwriteNote = ' Existing files with matching names will be overwritten.';
    }
  }

  const confirmed = await confirmAction({
    title: 'Confirm upload',
    message: `Upload ${valid.length} file(s) (${formatBytes(totalBytes)}) to ${destDir}?${overwriteNote}`,
    details: formatUploadPreview(valid),
    confirmLabel: 'Upload',
  });
  if (!confirmed) return false;

  let jobId = null;
  try {
    state.jobsHidden = false;
    const initData = await apiPost('/api/upload/init', {
      destDir,
      total: valid.length,
      totalBytes,
    });
    jobId = initData.jobId;
    pollJobs();

    for (const item of valid) {
      const q = new URLSearchParams({
        destDir,
        relPath: item.relPath,
        jobId,
        fileBytes: String(item.file.size || 0),
      });
      const res = await fetch(`/api/upload?${q}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-CSRF-Token': CSRF_TOKEN,
        },
        body: item.file,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Upload failed (${res.status})`);
      }
      pollJobs();
    }

    showToast(`Uploaded ${valid.length} file(s) to ${destDir}`, 'ok');
    await onUploadedCallback({
      refreshBookmarks: destDir === '/sdcard',
    });
    pollJobs();
    return true;
  } catch (e) {
    if (jobId) {
      await apiPost('/api/upload/finish', { jobId, error: e.message }).catch(() => {});
      pollJobs();
    }
    showToast(e.message, 'err');
    return false;
  }
}

export function closeUploadMenu() {
  $('uploadMenu').classList.remove('open');
}

export function initUploadEvents() {
  $('uploadMenuBtn').onclick = (ev) => {
    ev.stopPropagation();
    $('sizesMenu').classList.remove('open');
    $('uploadMenu').classList.toggle('open');
  };

  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#uploadMenuWrap')) closeUploadMenu();
  });

  $('uploadFilesBtn').onclick = () => {
    closeUploadMenu();
    const input = $('uploadFilesInput');
    input.value = '';
    input.click();
  };

  $('uploadFolderBtn').onclick = () => {
    closeUploadMenu();
    const input = $('uploadFolderInput');
    input.value = '';
    input.click();
  };

  $('uploadFilesInput').onchange = async (ev) => {
    const files = Array.from(ev.target.files || []);
    if (files.length === 0) return;
    const items = files.map((file) => ({ file, relPath: file.name }));
    await uploadFileEntries(items, state.currentPath);
    ev.target.value = '';
  };

  $('uploadFolderInput').onchange = async (ev) => {
    const files = Array.from(ev.target.files || []);
    if (files.length === 0) return;
    const items = files.map((file) => ({
      file,
      relPath: file.webkitRelativePath || file.name,
    }));
    await uploadFileEntries(items, state.currentPath);
    ev.target.value = '';
  };

  // Drag-and-drop from OS file manager onto #contentWrap (current folder)
  const wrap = $('contentWrap');
  let dragDepth = 0;

  wrap.addEventListener('dragenter', (ev) => {
    if (!isExternalFileDrag(ev)) return;
    ev.preventDefault();
    dragDepth += 1;
    showUploadDropOverlay(state.currentPath);
  });

  wrap.addEventListener('dragover', (ev) => {
    if (!isExternalFileDrag(ev)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    showUploadDropOverlay(state.currentPath);
  });

  wrap.addEventListener('dragleave', (ev) => {
    if (!isExternalFileDrag(ev)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) hideUploadDropOverlay();
  });

  wrap.addEventListener('drop', async (ev) => {
    if (!isExternalFileDrag(ev)) return;
    ev.preventDefault();
    dragDepth = 0;
    hideUploadDropOverlay();
    const items = await extractDroppedFiles(ev.dataTransfer);
    if (items.length > 0) {
      await uploadFileEntries(items, state.currentPath);
    }
  });
}
