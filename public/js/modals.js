import { getPreviewKind, icon } from './icons.js';
import { $, TEXT_PREVIEW_MAX_BYTES, state } from './state.js';
import { apiGet, apiPost, escapeHtml, formatBytes, formatPathsPreview } from './api.js';
import { confirmAction, showToast } from './ui.js';
import { startPull } from './jobs-drawer.js';
import {
  extractDroppedFiles,
  hideUploadDropOverlay,
  isExternalFileDrag,
  uploadFileEntries,
} from './upload.js';

let fsChangeHandler = async () => {};

export function registerFsChangeHandler(fn) {
  fsChangeHandler = fn;
}

// Drag and drop helpers
export function attachDragSource(el, entryPath) {
  el.draggable = true;
  el.addEventListener('dragstart', (ev) => {
    if (state.selected.has(entryPath)) {
      state.draggingPaths = Array.from(state.selected);
    } else {
      state.draggingPaths = [entryPath];
    }
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', JSON.stringify(state.draggingPaths));
  });
  el.addEventListener('dragend', () => {
    state.draggingPaths = [];
    document.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target'));
  });
}

export function attachDropTarget(el, destDir) {
  el.addEventListener('dragover', (ev) => {
    if (isExternalFileDrag(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      ev.dataTransfer.dropEffect = 'copy';
      hideUploadDropOverlay();
      el.classList.add('drop-target');
      return;
    }
    if (state.draggingPaths.length === 0) return;
    if (state.draggingPaths.some((p) => p === destDir || destDir.startsWith(`${p}/`))) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', () => {
    el.classList.remove('drop-target');
  });
  el.addEventListener('drop', async (ev) => {
    if (isExternalFileDrag(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
      el.classList.remove('drop-target');
      hideUploadDropOverlay();
      const items = await extractDroppedFiles(ev.dataTransfer);
      if (items.length > 0) {
        await uploadFileEntries(items, destDir);
      }
      return;
    }
    ev.preventDefault();
    el.classList.remove('drop-target');
    const paths = state.draggingPaths.slice();
    state.draggingPaths = [];
    if (paths.length === 0) return;
    await executeMove(paths, destDir);
  });
}

// Create Folder Modal
export function openMkdirModal(parentPath, onCreated) {
  state.mkdirParent = parentPath;
  state.mkdirCallback = onCreated || null;
  $('mkdirParentLabel').textContent = parentPath;
  $('mkdirNameInput').value = '';
  $('mkdirError').style.display = 'none';
  $('mkdirModal').classList.add('open');
  setTimeout(() => $('mkdirNameInput').focus(), 40);
}

export function closeMkdirModal() {
  $('mkdirModal').classList.remove('open');
}

// Delete with confirmation
export async function executeDelete(paths) {
  if (!paths || paths.length === 0) return false;
  const confirmed = await confirmAction({
    title: 'Confirm deletion',
    message: `Permanently delete ${paths.length} item(s) from the device? This cannot be undone.`,
    details: formatPathsPreview(paths),
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!confirmed) return false;

  try {
    const data = await apiPost('/api/delete', { paths });
    showToast(`Deleted ${data.deleted} item(s)`, 'ok');
    if (state.previewPath && paths.includes(state.previewPath)) {
      closePreview();
    }
    state.selected.clear();
    const touchedRoot = paths.some((p) => p.startsWith('/sdcard/') && p.split('/').length === 3);
    await fsChangeHandler({ refreshBookmarks: touchedRoot });
    return true;
  } catch (e) {
    showToast(e.message, 'err');
    return false;
  }
}

// Move with confirmation
export async function executeMove(sources, destDir) {
  if (!sources || sources.length === 0) return false;
  const confirmed = await confirmAction({
    title: 'Confirm move',
    message: `Move ${sources.length} item(s) to ${destDir}?`,
    details: formatPathsPreview(sources),
    confirmLabel: 'Move',
  });
  if (!confirmed) return false;

  try {
    const data = await apiPost('/api/move', { sources, destDir });
    if (data.moved === 0) {
      showToast('Items are already in that folder', 'ok');
    } else {
      showToast(`Moved ${data.moved} item(s) to ${destDir}`, 'ok');
    }
    state.selected.clear();
    const touchedRoot =
      destDir === '/sdcard' ||
      sources.some((s) => s.startsWith('/sdcard/') && s.split('/').length === 3);
    await fsChangeHandler({ refreshBookmarks: touchedRoot });
    return true;
  } catch (e) {
    showToast(e.message, 'err');
    return false;
  }
}

export function openMoveModal(sources) {
  if (!sources || sources.length === 0) return;
  state.moveSources = sources.slice();
  $('moveError').style.display = 'none';
  const label =
    sources.length === 1
      ? `1 item: ${sources[0].split('/').pop()}`
      : `${sources.length} selected items`;
  $('moveSummary').textContent = `Moving: ${label}`;

  const bmWrap = $('pickerBookmarks');
  bmWrap.innerHTML = '';
  for (const bm of state.bookmarks.slice(0, 10)) {
    const b = document.createElement('button');
    b.className = 'sm';
    b.innerHTML = `${icon(bm.icon, 13)}<span>${escapeHtml(bm.label)}</span>`;
    b.onclick = () => loadPickerDir(bm.path);
    bmWrap.appendChild(b);
  }

  $('moveModal').classList.add('open');
  loadPickerDir(state.currentPath);
}

export function closeMoveModal() {
  $('moveModal').classList.remove('open');
  state.moveSources = [];
}

async function loadPickerDir(targetPath, nocache = false) {
  state.pickerPath = targetPath;
  $('pickerPathInput').value = targetPath;
  $('moveTargetHint').textContent = `Target: ${targetPath}`;
  $('pickerUpBtn').disabled = targetPath === '/';
  $('moveError').style.display = 'none';
  const list = $('pickerList');
  list.innerHTML = `<div class="empty" style="padding:18px;">Loading...</div>`;

  try {
    const q = new URLSearchParams({
      path: targetPath,
      hidden: '0',
      nocache: nocache ? '1' : '0',
    });
    const data = await apiGet(`/api/list?${q}`);
    state.pickerPath = data.path;
    $('pickerPathInput').value = data.path;
    $('moveTargetHint').textContent = `Target: ${data.path}`;

    const dirs = (data.entries || []).filter((e) => e.type === 'dir');
    if (dirs.length === 0) {
      list.innerHTML = `<div class="empty" style="padding:18px;">No subfolders</div>`;
      return;
    }
    list.innerHTML = '';
    for (const d of dirs) {
      const btn = document.createElement('button');
      btn.className = 'picker-row';
      btn.innerHTML = `${icon('folder', 15)}<span>${escapeHtml(d.name)}</span>`;
      btn.onclick = () => loadPickerDir(d.path);
      list.appendChild(btn);
    }
  } catch (e) {
    list.innerHTML = `<div class="error-box" style="padding:18px;">${escapeHtml(e.message)}</div>`;
  }
}

// Preview Modal (built with DOM elements rather than raw innerHTML)
function getPreviewableList() {
  return state.filtered.filter((e) => getPreviewKind(e));
}

function preloadAdjacentImages(list, idx) {
  for (const offset of [-1, 1]) {
    const neighbor = list[idx + offset];
    if (neighbor && getPreviewKind(neighbor) === 'image') {
      const pre = new Image();
      pre.src = `/api/preview?path=${encodeURIComponent(neighbor.path)}`;
    }
  }
}

export async function openPreview(filePath, entryOverride = null) {
  const entry = entryOverride || state.entries.find((e) => e.path === filePath);
  if (!entry) return;
  const kind = getPreviewKind(entry);
  if (!kind) return;

  state.previewPath = filePath;
  $('previewModal').classList.add('open');
  $('modalTitle').textContent = entry.name;
  $('modalMeta').textContent = `${entry.path} | ${formatBytes(entry.size)} | ${entry.mtime}`;
  const body = $('modalBody');
  body.textContent = 'Loading preview...';

  const url = `/api/preview?path=${encodeURIComponent(entry.path)}`;
  if (kind === 'image') {
    const img = document.createElement('img');
    img.src = url;
    img.alt = entry.name;
    body.replaceChildren(img);
  } else if (kind === 'video') {
    const video = document.createElement('video');
    video.src = url;
    video.controls = true;
    video.autoplay = true;
    body.replaceChildren(video);
  } else if (kind === 'audio') {
    const audio = document.createElement('audio');
    audio.src = url;
    audio.controls = true;
    audio.autoplay = true;
    body.replaceChildren(audio);
  } else if (kind === 'pdf') {
    const iframe = document.createElement('iframe');
    iframe.src = url;
    body.replaceChildren(iframe);
  } else if (kind === 'text') {
    try {
      const res = await fetch(`${url}&maxBytes=${TEXT_PREVIEW_MAX_BYTES}`, {
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const truncated = res.headers.get('x-preview-truncated') === '1';
      const text = await res.text();
      const children = [];
      if (truncated) {
        const banner = document.createElement('div');
        banner.className = 'preview-truncated-banner';
        banner.textContent = `Showing first ${formatBytes(TEXT_PREVIEW_MAX_BYTES)} of ${formatBytes(entry.size)} — download file to view full contents.`;
        children.push(banner);
      }
      const pre = document.createElement('pre');
      pre.textContent = text;
      children.push(pre);
      body.replaceChildren(...children);
    } catch (e) {
      body.textContent = 'Failed to load file: ' + e.message;
    }
  }

  const list = getPreviewableList();
  const idx = list.findIndex((e) => e.path === filePath);
  $('modalPrevBtn').disabled = idx <= 0;
  $('modalNextBtn').disabled = idx < 0 || idx >= list.length - 1;
  preloadAdjacentImages(list, idx);
}

export function closePreview() {
  state.previewPath = null;
  $('previewModal').classList.remove('open');
  $('modalBody').replaceChildren();
}

export function stepPreview(delta) {
  if (!state.previewPath) return;
  const list = getPreviewableList();
  const idx = list.findIndex((e) => e.path === state.previewPath);
  const next = list[idx + delta];
  if (next) openPreview(next.path);
}

export function initModalEvents() {
  $('mkdirForm').onsubmit = async (ev) => {
    ev.preventDefault();
    const name = $('mkdirNameInput').value.trim();
    if (!name) return;
    $('mkdirSubmitBtn').disabled = true;
    $('mkdirError').style.display = 'none';
    try {
      const data = await apiPost('/api/mkdir', {
        parentPath: state.mkdirParent,
        name,
      });
      closeMkdirModal();
      showToast(`Created folder: ${name}`, 'ok');
      const refreshBookmarks = state.mkdirParent === '/sdcard';
      if (state.mkdirCallback) {
        if (refreshBookmarks) await fsChangeHandler({ refreshBookmarks: true, skipReloadDir: true });
        state.mkdirCallback(data.path);
      } else {
        await fsChangeHandler({ refreshBookmarks });
      }
    } catch (e) {
      $('mkdirError').textContent = e.message;
      $('mkdirError').style.display = 'block';
    } finally {
      $('mkdirSubmitBtn').disabled = false;
    }
  };

  $('mkdirCloseBtn').onclick = closeMkdirModal;
  $('mkdirCancelBtn').onclick = closeMkdirModal;
  $('mkdirModal').onclick = (e) => {
    if (e.target === $('mkdirModal')) closeMkdirModal();
  };

  $('pickerUpBtn').onclick = () => {
    if (state.pickerPath === '/') return;
    const parts = state.pickerPath.split('/').filter(Boolean);
    parts.pop();
    loadPickerDir(parts.length ? '/' + parts.join('/') : '/');
  };
  $('pickerGoBtn').onclick = () => {
    const p = $('pickerPathInput').value.trim();
    if (p) loadPickerDir(p);
  };
  $('pickerPathInput').onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('pickerGoBtn').click();
    }
  };
  $('pickerNewFolderBtn').onclick = () => {
    openMkdirModal(state.pickerPath, async (createdPath) => {
      await loadPickerDir(createdPath, true);
      await fsChangeHandler({ refreshBookmarks: false });
    });
  };
  $('moveConfirmBtn').onclick = async () => {
    const dest = $('pickerPathInput').value.trim() || state.pickerPath;
    $('moveConfirmBtn').disabled = true;
    const ok = await executeMove(state.moveSources, dest);
    $('moveConfirmBtn').disabled = false;
    if (ok) closeMoveModal();
  };
  $('moveCloseBtn').onclick = closeMoveModal;
  $('moveCancelBtn').onclick = closeMoveModal;
  $('moveModal').onclick = (e) => {
    if (e.target === $('moveModal')) closeMoveModal();
  };

  $('modalCloseBtn').onclick = closePreview;
  $('modalPrevBtn').onclick = () => stepPreview(-1);
  $('modalNextBtn').onclick = () => stepPreview(1);
  $('modalMoveBtn').onclick = () => {
    if (state.previewPath) openMoveModal([state.previewPath]);
  };
  $('modalPullBtn').onclick = () => {
    if (state.previewPath) startPull([state.previewPath]);
  };
  $('modalDeleteBtn').onclick = () => {
    if (state.previewPath) executeDelete([state.previewPath]);
  };
  $('previewModal').onclick = (e) => {
    if (e.target === $('previewModal')) closePreview();
  };
}
