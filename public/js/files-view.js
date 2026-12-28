import {
  SYSTEM_BOOKMARK_NAMES,
  SYSTEM_BOOKMARK_ORDER,
  getBookmarkIcon,
  getEntryIconInfo,
  getPreviewKind,
  icon,
} from './icons.js';
import { $, RENDER_BATCH, STORAGE_KEYS, state } from './state.js';
import { apiGet, apiPost, escapeHtml, formatBytes, thumbUrl } from './api.js';
import { setMobileSidebarOpen, showToast } from './ui.js';
import { startPull } from './jobs-drawer.js';
import { openSetupWizard, updateSetupWizardFromStatus } from './setup-wizard.js';
import {
  attachDragSource,
  attachDropTarget,
  executeDelete,
  openMkdirModal,
  openMoveModal,
  openPreview,
} from './modals.js';

let tabSwitchCallback = () => {};
export function registerTabSwitchCallback(fn) {
  tabSwitchCallback = fn;
}

const thumbObserver = new IntersectionObserver(
  (items) => {
    for (const item of items) {
      if (!item.isIntersecting) continue;
      const img = item.target;
      const src = img.dataset.src;
      if (src) {
        img.src = src;
        delete img.dataset.src;
      }
      thumbObserver.unobserve(img);
    }
  },
  { root: $('contentWrap'), rootMargin: '360px 0px' }
);

function getActiveViewItemsCount() {
  if (state.viewMode === 'gallery') {
    return state.filtered.filter((e) => e.type !== 'dir').length;
  }
  return state.filtered.length;
}

export async function fetchStatus() {
  const setupBtn = $('setupBtn');
  try {
    const data = await apiGet('/api/status');
    const wasConnected = state.lastConnected;
    state.latestStatus = data;
    state.lastConnected = Boolean(data.connected);

    if (data.defaultDest && !state.defaultDest) {
      state.defaultDest = data.defaultDest;
      if (!$('destDirInput').value) {
        const savedDest = localStorage.getItem(STORAGE_KEYS.destDir);
        $('destDirInput').value = savedDest || data.defaultDest;
      }
    }

    setupBtn.classList.remove('conn-ok', 'conn-warn', 'conn-err');
    if (data.connected && data.device) {
      setupBtn.classList.add('conn-ok');
      setupBtn.title = `Connected: ${data.device.model} (${data.device.serial}) — click to manage`;
    } else if (data.device) {
      setupBtn.classList.add('conn-warn');
      setupBtn.title = `${data.device.serial}: ${data.device.state} — click to authorize`;
    } else if (data.adb && !data.adb.available) {
      setupBtn.classList.add('conn-err');
      setupBtn.title = 'ADB not installed — click to set up';
    } else {
      setupBtn.classList.add('conn-err');
      setupBtn.title = 'No ADB device connected — click to connect';
    }

    if (data.storage) {
      const pct = Math.min(100, Math.max(0, parseInt(String(data.storage.usePct || '0'), 10) || 0));
      $('storageBox').style.display = 'flex';
      $('storageText').textContent = `${data.storage.used} / ${data.storage.size}`;
      $('storageBox').title = `Storage: ${data.storage.used} / ${data.storage.size} (${data.storage.avail} free, ${pct}% used)`;
      const arc = $('storagePieArc');
      if (arc) {
        arc.setAttribute('stroke-dasharray', `${pct}, 100`);
        arc.classList.toggle('warn', pct >= 80 && pct < 92);
        arc.classList.toggle('danger', pct >= 92);
      }
    } else {
      $('storageBox').style.display = 'none';
    }

    updateSetupWizardFromStatus(data);

    if (!state.hasCheckedInitialDevice) {
      state.hasCheckedInitialDevice = true;
      if (!data.connected) {
        openSetupWizard('usb');
      }
    } else if (!wasConnected && data.connected) {
      loadSidebarBookmarks(true);
      loadDir(state.currentPath || '/sdcard', true);
    }
  } catch {
    setupBtn.classList.remove('conn-ok', 'conn-warn');
    setupBtn.classList.add('conn-err');
    setupBtn.title = 'Connection error — click to open ADB setup';
  }
}

export async function loadSidebarBookmarks(nocache = false) {
  try {
    const q = new URLSearchParams({ path: '/sdcard', hidden: '0', nocache: nocache ? '1' : '0' });
    const data = await apiGet(`/api/list?${q}`);
    const dirs = (data.entries || []).filter(
      (e) => e.type === 'dir' && SYSTEM_BOOKMARK_NAMES.has(e.name.toLowerCase())
    );
    dirs.sort((a, b) => {
      const ia = SYSTEM_BOOKMARK_ORDER.indexOf(a.name.toLowerCase());
      const ib = SYSTEM_BOOKMARK_ORDER.indexOf(b.name.toLowerCase());
      return ia - ib;
    });
    state.bookmarks = [
      { label: 'Internal Storage', path: '/sdcard', icon: 'hard-drive' },
      ...dirs.map((d) => ({
        label: d.name,
        path: d.path,
        icon: getBookmarkIcon(d.name),
      })),
    ];
    renderBookmarks();
  } catch {
    // Keep existing bookmarks on transient error
  }
}

export function recordRecentFolder(folderPath) {
  if (!folderPath || folderPath === '/' || folderPath === '/sdcard') return;
  const parts = folderPath.split('/').filter(Boolean);
  const name = parts[parts.length - 1] || folderPath;
  state.recentFolders = [
    { path: folderPath, name },
    ...state.recentFolders.filter((item) => item.path !== folderPath),
  ].slice(0, 8);
  localStorage.setItem(STORAGE_KEYS.recentFolders, JSON.stringify(state.recentFolders));
  renderRecentFolders();
}

export function clearRecentFolders() {
  state.recentFolders = [];
  localStorage.removeItem(STORAGE_KEYS.recentFolders);
  renderRecentFolders();
}

export function renderRecentFolders() {
  const box = $('recentFolders');
  if (!box) return;
  box.innerHTML = '';

  if (state.recentFolders.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'recent-empty';
    empty.textContent = 'No recent folders yet';
    box.appendChild(empty);
    return;
  }

  for (const item of state.recentFolders) {
    const btn = document.createElement('button');
    btn.className = 'bm' + (state.currentPath === item.path ? ' active' : '');
    btn.title = item.path;
    btn.innerHTML = `${icon('clock', 15)}<span class="bm-label">${escapeHtml(item.name)}</span>`;
    btn.onclick = () => {
      setMobileSidebarOpen(false);
      tabSwitchCallback('files');
      loadDir(item.path);
    };
    attachDropTarget(btn, item.path);
    box.appendChild(btn);
  }
}

export function renderBookmarks() {
  const box = $('bookmarks');
  box.innerHTML = '';
  for (const bm of state.bookmarks) {
    const btn = document.createElement('button');
    btn.className = 'bm' + (state.currentPath === bm.path ? ' active' : '');
    btn.title = `${bm.label} (${bm.path})`;
    btn.innerHTML = `${icon(bm.icon, 16)}<span class="bm-label">${escapeHtml(bm.label)}</span>`;
    btn.onclick = () => {
      setMobileSidebarOpen(false);
      tabSwitchCallback('files');
      loadDir(bm.path);
    };
    attachDropTarget(btn, bm.path);
    box.appendChild(btn);
  }
}

export function renderBreadcrumbs() {
  const bc = $('breadcrumbs');
  bc.innerHTML = '';
  const parts = state.currentPath.split('/').filter(Boolean);
  const makeCrumb = (label, target, isLast) => {
    const btn = document.createElement('button');
    btn.className = 'crumb' + (isLast ? ' last' : '');
    btn.textContent = label;
    btn.onclick = () => loadDir(target);
    if (!isLast) attachDropTarget(btn, target);
    return btn;
  };
  bc.appendChild(makeCrumb('/', '/', parts.length === 0));
  let acc = '';
  parts.forEach((part, idx) => {
    acc += '/' + part;
    const target = acc;
    if (idx > 0) {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.textContent = '/';
      bc.appendChild(sep);
    }
    bc.appendChild(makeCrumb(part, target, idx === parts.length - 1));
  });
  $('upBtn').disabled = state.currentPath === '/';
}

export function updateSortIndicators() {
  document.querySelectorAll('th.sortable').forEach((th) => {
    const key = th.dataset.sort;
    const isActive = state.sortBy === key;
    th.classList.toggle('active', isActive);
    const ind = th.querySelector('.sort-ind');
    if (ind) {
      ind.innerHTML = isActive
        ? icon(state.sortDir === 'asc' ? 'arrow-up' : 'arrow-down', 13)
        : icon('chevrons-up-down', 12);
    }
  });
  $('sortSelect').value = state.sortBy;
  $('sortDirBtn').innerHTML = icon(
    state.sortDir === 'asc' ? 'arrow-up-narrow-wide' : 'arrow-down-wide-narrow',
    15
  );
}

function updateCurrentDirCountBadge() {
  const badge = $('dirItemCount');
  const count = state.entries.length;
  badge.style.display = 'inline-flex';
  badge.textContent = `${count} ${count === 1 ? 'item' : 'items'}`;
  badge.classList.toggle('is-empty', count === 0);
}

let autoSizesBusy = false;
export async function runAutoSizesIfNeeded(dirPath) {
  if (!state.autoSizes || autoSizesBusy) return;
  const missing = state.entries.some((e) => e.type === 'dir' && !e.sizeHuman);
  if (!missing) return;
  autoSizesBusy = true;
  try {
    const data = await apiPost('/api/sizes-all', { path: dirPath });
    if (state.currentPath !== dirPath) return;
    const map = data.sizes || {};
    for (const entry of state.entries) {
      if (entry.type === 'dir' && map[entry.path]) {
        entry.sizeBytes = map[entry.path].sizeBytes;
        entry.sizeHuman = map[entry.path].sizeHuman;
      }
    }
    applyFilterAndSort();
  } catch {
    // Ignore background auto-size errors
  } finally {
    autoSizesBusy = false;
  }
}

async function fetchFolderCounts(dirPath, nocache = false) {
  try {
    const q = new URLSearchParams({
      path: dirPath,
      nocache: nocache ? '1' : '0',
    });
    const data = await apiGet(`/api/folder-counts?${q}`);
    if (state.currentPath !== dirPath) return;
    const counts = data.counts || {};
    let changed = false;
    for (const entry of state.entries) {
      if (entry.type === 'dir' && Object.prototype.hasOwnProperty.call(counts, entry.path)) {
        entry.itemCount = counts[entry.path];
        changed = true;
      }
    }
    if (changed) renderView();
  } catch {
    // Ignore transient count failures
  }
}

export async function loadDir(targetPath, nocache = false) {
  state.currentPath = targetPath;
  state.selected.clear();
  state.lastCheckedIdx = -1;
  state.renderLimit = RENDER_BATCH;
  $('dirSizeOut').textContent = '';
  $('dirItemCount').style.display = 'none';
  renderBookmarks();
  renderBreadcrumbs();
  updateSelectionBar();

  $('listTable').style.display = state.viewMode === 'list' ? '' : 'none';
  $('galleryView').style.display = state.viewMode === 'gallery' ? '' : 'none';
  if (state.viewMode === 'list') {
    $('fileTbody').innerHTML = `<tr><td colspan="7" class="empty">Loading...</td></tr>`;
  } else {
    $('galleryView').innerHTML = `<div class="empty">Loading...</div>`;
  }

  try {
    const q = new URLSearchParams({
      path: targetPath,
      hidden: state.hidden ? '1' : '0',
      nocache: nocache ? '1' : '0',
    });
    const data = await apiGet(`/api/list?${q}`);
    state.currentPath = data.path;
    state.entries = data.entries || [];
    recordRecentFolder(data.path);
    renderBreadcrumbs();
    renderBookmarks();
    renderRecentFolders();
    updateCurrentDirCountBadge();
    updateSortIndicators();
    applyFilterAndSort();
    if (state.entries.some((e) => e.type === 'dir')) {
      fetchFolderCounts(data.path, nocache);
      runAutoSizesIfNeeded(data.path);
    }
  } catch (e) {
    if (!state.lastConnected) {
      const box = document.createElement('div');
      box.className = 'empty-setup-cta';
      const title = document.createElement('div');
      title.innerHTML = `${icon('plug', 26)}`;
      const msg = document.createElement('div');
      msg.textContent = 'Connect an Android device via USB or Wi-Fi to browse your files.';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'primary sm';
      btn.innerHTML = `${icon('plug', 14)}<span>Open Connection Setup</span>`;
      btn.onclick = () => openSetupWizard('usb');
      box.append(title, msg, btn);

      if (state.viewMode === 'list') {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 7;
        td.appendChild(box);
        tr.appendChild(td);
        $('fileTbody').replaceChildren(tr);
      } else {
        $('galleryView').replaceChildren(box);
      }
      return;
    }

    if (state.viewMode === 'list') {
      $('fileTbody').innerHTML = `<tr><td colspan="7" class="error-box">${escapeHtml(e.message)}</td></tr>`;
    } else {
      $('galleryView').innerHTML = `<div class="error-box">${escapeHtml(e.message)}</div>`;
    }
  }
}

function sortableSize(entry) {
  if (entry.type === 'dir') {
    return Number.isFinite(entry.sizeBytes) ? entry.sizeBytes : -1;
  }
  return entry.size;
}

export function applyFilterAndSort() {
  const f = state.filter.trim().toLowerCase();
  const list = state.entries.filter((e) => !f || e.name.toLowerCase().includes(f));
  const mul = state.sortDir === 'asc' ? 1 : -1;

  list.sort((a, b) => {
    const aDir = a.type === 'dir';
    const bDir = b.type === 'dir';
    if (aDir !== bDir) return aDir ? -1 : 1;
    if (state.sortBy === 'items') {
      const ai = Number.isFinite(a.itemCount) ? a.itemCount : -1;
      const bi = Number.isFinite(b.itemCount) ? b.itemCount : -1;
      return (ai - bi) * mul;
    }
    if (state.sortBy === 'size') return (sortableSize(a) - sortableSize(b)) * mul;
    if (state.sortBy === 'mtime') return a.mtime.localeCompare(b.mtime) * mul;
    return a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }) * mul;
  });

  state.filtered = list;
  state.renderLimit = RENDER_BATCH;
  renderView();
}

export function setViewMode(mode) {
  state.viewMode = mode;
  $('viewListBtn').classList.toggle('active', mode === 'list');
  $('viewGalleryBtn').classList.toggle('active', mode === 'gallery');
  state.renderLimit = RENDER_BATCH;
  renderView();
}

export function renderView() {
  thumbObserver.disconnect();
  if (state.viewMode === 'gallery') {
    $('listTable').style.display = 'none';
    $('galleryView').style.display = '';
    renderGallery();
  } else {
    $('galleryView').style.display = 'none';
    $('listTable').style.display = '';
    renderTable();
  }
  updateSelectionBar();
}

export function updateSelectionBar() {
  const n = state.selected.size;
  const bar = $('selectionBar');
  if (n > 0 && state.activeMainTab === 'files') {
    bar.classList.add('show');
    $('selCount').textContent = `${n} selected`;
  } else {
    bar.classList.remove('show');
  }
  const allChk = $('selectAllChk');
  allChk.checked =
    state.filtered.length > 0 && state.filtered.every((e) => state.selected.has(e.path));
}

function toggleSelectWithShift(entryPath, idx, list, checked, shiftKey) {
  if (shiftKey && state.lastCheckedIdx !== -1) {
    const [start, end] = [state.lastCheckedIdx, idx].sort((a, b) => a - b);
    for (let i = start; i <= end; i++) {
      const p = list[i].path;
      if (checked) state.selected.add(p);
      else state.selected.delete(p);
    }
  } else {
    if (checked) state.selected.add(entryPath);
    else state.selected.delete(entryPath);
  }
  state.lastCheckedIdx = idx;
  renderView();
}

async function fetchSingleFolderSize(entry, refresh = false) {
  const q = new URLSearchParams({
    path: entry.path,
    refresh: refresh ? '1' : '0',
  });
  const d = await apiGet(`/api/size?${q}`);
  entry.sizeBytes = d.sizeBytes;
  entry.sizeHuman = d.size;
  return d.size;
}

function renderTable() {
  const tbody = $('fileTbody');
  const sentinel = $('scrollSentinel');

  if (state.filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty">No files to display</td></tr>`;
    sentinel.style.display = 'none';
    return;
  }

  const slice = state.filtered.slice(0, state.renderLimit);
  const frag = document.createDocumentFragment();

  slice.forEach((entry, idx) => {
    const tr = document.createElement('tr');
    const isSelected = state.selected.has(entry.path);
    const isEmptyDir = entry.type === 'dir' && entry.itemCount === 0;
    const classes = [];
    if (isSelected) classes.push('selected');
    if (isEmptyDir) classes.push('is-empty-dir');
    if (classes.length) tr.className = classes.join(' ');
    attachDragSource(tr, entry.path);
    if (entry.type === 'dir') attachDropTarget(tr, entry.path);

    const tdCb = document.createElement('td');
    tdCb.className = 'col-cb';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isSelected;
    cb.onclick = (ev) => {
      ev.stopPropagation();
      toggleSelectWithShift(entry.path, idx, state.filtered, cb.checked, ev.shiftKey);
    };
    tdCb.appendChild(cb);

    const tdName = document.createElement('td');
    const nameDiv = document.createElement('div');
    nameDiv.className = 'name-cell';
    const info = getEntryIconInfo(entry);
    const iconWrap = document.createElement('span');
    iconWrap.className = `icon-box ${info.cls}`;
    iconWrap.innerHTML = icon(info.name, 16);
    const link = document.createElement('span');
    link.className = 'entry-link' + (entry.type === 'dir' ? ' dir' : '');
    link.textContent = entry.name + (entry.linkTarget ? ` -> ${entry.linkTarget}` : '');
    link.title = entry.path;
    link.onclick = () => {
      if (entry.type === 'dir') {
        loadDir(entry.path);
      } else if (getPreviewKind(entry)) {
        openPreview(entry.path);
      } else {
        window.location.href = `/api/download?path=${encodeURIComponent(entry.path)}`;
      }
    };
    nameDiv.append(iconWrap, link);
    tdName.appendChild(nameDiv);

    const tdItems = document.createElement('td');
    tdItems.className = 'col-items';
    if (entry.type === 'dir') {
      tdItems.textContent = Number.isFinite(entry.itemCount) ? String(entry.itemCount) : '...';
    } else {
      tdItems.textContent = '-';
    }

    const tdSize = document.createElement('td');
    tdSize.className = 'col-size';
    if (entry.type === 'dir') {
      if (entry.sizeHuman) {
        const span = document.createElement('span');
        span.className = 'size-cached';
        span.textContent = entry.sizeHuman;
        span.title = 'Cached in SQLite. Click to recalculate.';
        span.onclick = async () => {
          span.textContent = '...';
          try {
            await fetchSingleFolderSize(entry, true);
            applyFilterAndSort();
          } catch {
            span.textContent = '-';
          }
        };
        tdSize.appendChild(span);
      } else {
        const btn = document.createElement('button');
        btn.className = 'ghost sm';
        btn.textContent = 'Calculate';
        btn.title = 'Calculate folder size (du -sk, cached in SQLite)';
        btn.onclick = async () => {
          btn.disabled = true;
          btn.textContent = '...';
          try {
            await fetchSingleFolderSize(entry, false);
            applyFilterAndSort();
          } catch {
            tdSize.textContent = '-';
          }
        };
        tdSize.appendChild(btn);
      }
    } else {
      tdSize.textContent = formatBytes(entry.size);
    }

    const tdDate = document.createElement('td');
    tdDate.className = 'col-date';
    tdDate.textContent = entry.mtime;

    const tdAct = document.createElement('td');
    tdAct.className = 'col-actions';
    const actWrap = document.createElement('div');
    actWrap.className = 'row-actions';

    if (getPreviewKind(entry)) {
      const pvBtn = document.createElement('button');
      pvBtn.className = 'ghost sm icon-only';
      pvBtn.title = 'Preview';
      pvBtn.innerHTML = icon('eye', 14);
      pvBtn.onclick = () => openPreview(entry.path);
      actWrap.appendChild(pvBtn);
    }
    const mvBtn = document.createElement('button');
    mvBtn.className = 'ghost sm icon-only';
    mvBtn.title = 'Move';
    mvBtn.innerHTML = icon('folder-input', 14);
    mvBtn.onclick = () => openMoveModal([entry.path]);
    actWrap.appendChild(mvBtn);

    if (entry.type !== 'dir') {
      const dlBtn = document.createElement('button');
      dlBtn.className = 'ghost sm icon-only';
      dlBtn.title = 'Download in browser';
      dlBtn.innerHTML = icon('external-link', 14);
      dlBtn.onclick = () => {
        window.location.href = `/api/download?path=${encodeURIComponent(entry.path)}`;
      };
      actWrap.appendChild(dlBtn);
    }
    const pullBtn = document.createElement('button');
    pullBtn.className = 'sm icon-only';
    pullBtn.title = 'Pull to PC (ADB)';
    pullBtn.setAttribute('aria-label', 'Pull to PC');
    pullBtn.innerHTML = icon('download', 14);
    pullBtn.onclick = () => startPull([entry.path]);
    actWrap.appendChild(pullBtn);

    const delBtn = document.createElement('button');
    delBtn.className = 'ghost danger-ghost sm icon-only';
    delBtn.title = 'Delete permanently';
    delBtn.setAttribute('aria-label', 'Delete');
    delBtn.innerHTML = icon('trash-2', 14);
    delBtn.onclick = () => executeDelete([entry.path]);
    actWrap.appendChild(delBtn);

    const tdSpacer = document.createElement('td');
    tdSpacer.className = 'col-spacer';

    tdAct.appendChild(actWrap);
    tr.append(tdCb, tdName, tdItems, tdSize, tdDate, tdSpacer, tdAct);
    frag.appendChild(tr);
  });

  tbody.innerHTML = '';
  tbody.appendChild(frag);

  if (state.filtered.length > state.renderLimit) {
    sentinel.style.display = 'flex';
    sentinel.textContent = `Showing ${slice.length} of ${state.filtered.length} — scroll to load more`;
  } else {
    sentinel.style.display = 'none';
  }
}

function renderGallery() {
  const container = $('galleryView');
  const sentinel = $('scrollSentinel');
  container.innerHTML = '';

  const dirs = state.filtered.filter((e) => e.type === 'dir');
  const files = state.filtered.filter((e) => e.type !== 'dir');

  if (dirs.length > 0) {
    const title = document.createElement('div');
    title.className = 'gallery-section-title';
    title.textContent = `Folders (${dirs.length})`;
    container.appendChild(title);

    const chips = document.createElement('div');
    chips.className = 'folder-chips';
    for (const dir of dirs) {
      const btn = document.createElement('button');
      btn.className = 'folder-chip' + (dir.itemCount === 0 ? ' is-empty-dir' : '');
      btn.title = dir.path;
      const countTag = Number.isFinite(dir.itemCount)
        ? `<span class="folder-chip-size">${dir.itemCount}</span>`
        : '';
      const sizeTag = dir.sizeHuman
        ? `<span class="folder-chip-size">${escapeHtml(dir.sizeHuman)}</span>`
        : '';
      btn.innerHTML = `<span class="folder-chip-left">${icon('folder', 16)}<span class="folder-chip-name">${escapeHtml(dir.name)}</span></span><span style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">${countTag}${sizeTag}</span>`;
      btn.onclick = () => loadDir(dir.path);
      attachDragSource(btn, dir.path);
      attachDropTarget(btn, dir.path);
      chips.appendChild(btn);
    }
    container.appendChild(chips);
  }

  if (files.length > 0) {
    const title = document.createElement('div');
    title.className = 'gallery-section-title';
    title.textContent = `Files (${files.length})`;
    container.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'gallery-grid';
    const slice = files.slice(0, state.renderLimit);

    slice.forEach((entry, idx) => {
      const card = document.createElement('div');
      const isSelected = state.selected.has(entry.path);
      const isImage = getPreviewKind(entry) === 'image';
      card.className = 'g-card' + (isSelected ? ' selected' : '');
      attachDragSource(card, entry.path);

      const wrap = document.createElement('div');
      wrap.className = isImage ? 'g-thumb-wrap' : 'g-thumb-wrap g-file-tile';
      wrap.onclick = () => {
        if (getPreviewKind(entry)) {
          openPreview(entry.path);
        } else {
          window.location.href = `/api/download?path=${encodeURIComponent(entry.path)}`;
        }
      };

      if (isImage) {
        const img = document.createElement('img');
        img.alt = entry.name;
        img.decoding = 'async';
        img.loading = 'lazy';
        img.dataset.src = thumbUrl(entry);
        img.onload = () => wrap.classList.add('loaded');
        img.onerror = () => {
          wrap.classList.add('loaded');
          img.style.display = 'none';
        };
        wrap.appendChild(img);
        thumbObserver.observe(img);
      } else {
        const info = getEntryIconInfo(entry);
        const iconSpan = document.createElement('span');
        iconSpan.className = `icon-box ${info.cls}`;
        iconSpan.innerHTML = icon(info.name, 42);
        wrap.appendChild(iconSpan);

        const rawExt = (entry.ext || '').replace(/^\./, '');
        if (rawExt) {
          const badge = document.createElement('span');
          badge.className = 'g-ext-badge';
          badge.textContent = rawExt.toUpperCase();
          wrap.appendChild(badge);
        }
      }

      const cbBox = document.createElement('div');
      cbBox.className = 'g-cb';
      cbBox.onclick = (ev) => ev.stopPropagation();
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = isSelected;
      cb.onclick = (ev) => {
        ev.stopPropagation();
        toggleSelectWithShift(entry.path, idx, files, cb.checked, ev.shiftKey);
      };
      cbBox.appendChild(cb);
      wrap.appendChild(cbBox);

      const quick = document.createElement('div');
      quick.className = 'g-quick';
      const qMv = document.createElement('button');
      qMv.className = 'sm icon-only';
      qMv.title = 'Move';
      qMv.innerHTML = icon('folder-input', 13);
      qMv.onclick = (ev) => {
        ev.stopPropagation();
        openMoveModal([entry.path]);
      };
      const qPull = document.createElement('button');
      qPull.className = 'sm icon-only';
      qPull.title = 'Pull to PC (ADB)';
      qPull.innerHTML = icon('download', 13);
      qPull.onclick = (ev) => {
        ev.stopPropagation();
        startPull([entry.path]);
      };
      const qDel = document.createElement('button');
      qDel.className = 'sm icon-only danger-ghost';
      qDel.title = 'Delete permanently';
      qDel.innerHTML = icon('trash-2', 13);
      qDel.onclick = (ev) => {
        ev.stopPropagation();
        executeDelete([entry.path]);
      };
      quick.append(qMv, qPull, qDel);
      wrap.appendChild(quick);

      const meta = document.createElement('div');
      meta.className = 'g-meta';
      meta.innerHTML = `<div class="g-name" title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</div><div class="g-size">${formatBytes(entry.size)}</div>`;

      card.append(wrap, meta);
      grid.appendChild(card);
    });

    container.appendChild(grid);
    if (files.length > state.renderLimit) {
      sentinel.style.display = 'flex';
      sentinel.textContent = `Showing ${slice.length} of ${files.length} files — scroll to load more`;
    } else {
      sentinel.style.display = 'none';
    }
  } else if (dirs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No files or folders to display';
    container.appendChild(empty);
    sentinel.style.display = 'none';
  } else {
    sentinel.style.display = 'none';
  }
}

export function closeSizesMenu() {
  $('sizesMenu').classList.remove('open');
}

export function initFilesViewEvents() {
  const sentinelObserver = new IntersectionObserver(
    (items) => {
      if (!items.some((i) => i.isIntersecting)) return;
      const maxTotal = getActiveViewItemsCount();
      if (state.renderLimit < maxTotal) {
        state.renderLimit += RENDER_BATCH;
        renderView();
      }
    },
    { root: $('contentWrap'), rootMargin: '260px 0px' }
  );
  sentinelObserver.observe($('scrollSentinel'));

  document.querySelectorAll('th.sortable').forEach((th) => {
    th.addEventListener('click', (ev) => {
      if (ev.target.closest('.col-resizer')) return;
      if (Date.now() - state.lastResizeEnd < 180) return;
      const key = th.dataset.sort;
      if (!key) return;
      if (state.sortBy === key) {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortBy = key;
        state.sortDir = key === 'name' ? 'asc' : 'desc';
      }
      updateSortIndicators();
      applyFilterAndSort();
    });
  });

  $('upBtn').onclick = () => {
    if (state.currentPath === '/') return;
    const parts = state.currentPath.split('/').filter(Boolean);
    parts.pop();
    loadDir(parts.length ? '/' + parts.join('/') : '/');
  };
  $('newFolderBtn').onclick = () => openMkdirModal(state.currentPath);

  let filterTimer = null;
  $('filterInput').oninput = (e) => {
    const val = e.target.value;
    $('searchWrap').classList.toggle('has-value', val.trim().length > 0);
    if (filterTimer) clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      state.filter = val;
      applyFilterAndSort();
    }, 120);
  };

  $('destDirInput').onchange = (e) => {
    const val = e.target.value.trim();
    if (val) {
      localStorage.setItem(STORAGE_KEYS.destDir, val);
    } else {
      localStorage.removeItem(STORAGE_KEYS.destDir);
    }
  };

  $('sortSelect').onchange = (e) => {
    state.sortBy = e.target.value;
    updateSortIndicators();
    applyFilterAndSort();
  };
  $('sortDirBtn').onclick = () => {
    state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
    updateSortIndicators();
    applyFilterAndSort();
  };
  $('hiddenChk').onchange = (e) => {
    state.hidden = e.target.checked;
    loadDir(state.currentPath, false);
  };

  $('viewListBtn').onclick = () => setViewMode('list');
  $('viewGalleryBtn').onclick = () => setViewMode('gallery');

  $('sizesMenuBtn').onclick = (ev) => {
    ev.stopPropagation();
    const uploadMenu = $('uploadMenu');
    if (uploadMenu) uploadMenu.classList.remove('open');
    $('sizesMenu').classList.toggle('open');
  };
  document.addEventListener('click', (ev) => {
    if (!ev.target.closest('#sizesMenuWrap')) closeSizesMenu();
  });

  $('autoSizesChk').onchange = (e) => {
    state.autoSizes = e.target.checked;
    localStorage.setItem(STORAGE_KEYS.autoSizes, state.autoSizes ? '1' : '0');
    $('autoDot').classList.toggle('on', state.autoSizes);
    if (state.autoSizes) {
      runAutoSizesIfNeeded(state.currentPath);
    }
  };

  $('allSizesBtn').onclick = async () => {
    closeSizesMenu();
    const btn = $('allSizesBtn');
    btn.disabled = true;
    showToast('Calculating subfolder sizes...', 'ok');
    try {
      const data = await apiPost('/api/sizes-all', { path: state.currentPath });
      const map = data.sizes || {};
      for (const entry of state.entries) {
        if (entry.type === 'dir' && map[entry.path]) {
          entry.sizeBytes = map[entry.path].sizeBytes;
          entry.sizeHuman = map[entry.path].sizeHuman;
        }
      }
      applyFilterAndSort();
      showToast(`Cached sizes for ${data.count} folder(s)`, 'ok');
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('dirSizeBtn').onclick = async () => {
    closeSizesMenu();
    $('dirSizeBtn').disabled = true;
    $('dirSizeOut').textContent = 'Calculating...';
    try {
      const data = await apiGet(`/api/size?path=${encodeURIComponent(state.currentPath)}&refresh=1`);
      $('dirSizeOut').textContent = data.size || '?';
    } catch {
      $('dirSizeOut').textContent = 'Error';
    } finally {
      $('dirSizeBtn').disabled = false;
    }
  };

  $('selectAllChk').onchange = (e) => {
    if (e.target.checked) {
      state.filtered.forEach((item) => state.selected.add(item.path));
    } else {
      state.filtered.forEach((item) => state.selected.delete(item.path));
    }
    renderView();
  };
  $('moveSelectedBtn').onclick = () => openMoveModal(Array.from(state.selected));
  $('pullSelectedBtn').onclick = () => startPull(Array.from(state.selected));
  $('deleteSelectedBtn').onclick = () => executeDelete(Array.from(state.selected));
  $('clearSelBtn').onclick = () => {
    state.selected.clear();
    renderView();
  };
}
