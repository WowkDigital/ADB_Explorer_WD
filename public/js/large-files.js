import { getPreviewKind, icon } from './icons.js';
import { $, lfState, state } from './state.js';
import { apiGet, escapeHtml, formatBytes } from './api.js';
import { startPull } from './jobs-drawer.js';
import { executeDelete, openMoveModal, openPreview } from './modals.js';
import { loadDir } from './files-view.js';

let switchTabFn = () => {};
export function registerLargeFilesTabSwitch(fn) {
  switchTabFn = fn;
}

function getLfMinMb() {
  const val = parseFloat($('lfThresholdInput').value);
  const unit = $('lfUnitSelect').value;
  const base = Number.isFinite(val) && val > 0 ? val : 2;
  return Math.max(1, Math.round(unit === 'GB' ? base * 1024 : base));
}

function updateLfBulkBar() {
  const n = lfState.selected.size;
  const bulk = $('lfBulkActions');
  bulk.style.display = n > 0 ? 'inline-flex' : 'none';
  $('lfSelCount').textContent = `${n} selected`;
  $('lfSelectAllChk').checked =
    lfState.files.length > 0 && lfState.files.every((f) => lfState.selected.has(f.path));
}

export function renderLargeFiles() {
  const tbody = $('lfTbody');
  if (lfState.files.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="empty">No files found above the selected threshold</td></tr>`;
    updateLfBulkBar();
    return;
  }

  tbody.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const file of lfState.files) {
    const tr = document.createElement('tr');
    const checked = lfState.selected.has(file.path);
    if (checked) tr.className = 'selected';

    const tdCb = document.createElement('td');
    tdCb.className = 'col-cb';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.onchange = () => {
      if (cb.checked) lfState.selected.add(file.path);
      else lfState.selected.delete(file.path);
      tr.classList.toggle('selected', cb.checked);
      updateLfBulkBar();
    };
    tdCb.appendChild(cb);

    const tdName = document.createElement('td');
    const title = document.createElement('div');
    title.className = 'entry-link';
    title.textContent = file.name;
    title.title = file.path;
    title.onclick = () => {
      if (getPreviewKind(file)) {
        openPreview(file.path, file);
      } else {
        window.location.href = `/api/download?path=${encodeURIComponent(file.path)}`;
      }
    };
    const loc = document.createElement('span');
    loc.className = 'lf-path';
    loc.textContent = file.dir;
    loc.title = `Open folder: ${file.dir}`;
    loc.onclick = () => {
      switchTabFn('files');
      loadDir(file.dir);
    };
    tdName.append(title, loc);

    const tdSize = document.createElement('td');
    tdSize.className = 'col-size';
    tdSize.textContent = file.sizeHuman;

    const tdDate = document.createElement('td');
    tdDate.className = 'col-date';
    tdDate.textContent = file.mtime;

    const tdAct = document.createElement('td');
    tdAct.className = 'col-actions';
    const wrap = document.createElement('div');
    wrap.className = 'row-actions';

    const goBtn = document.createElement('button');
    goBtn.className = 'ghost sm icon-only';
    goBtn.title = 'Open parent folder';
    goBtn.innerHTML = icon('folder-open', 14);
    goBtn.onclick = () => {
      switchTabFn('files');
      loadDir(file.dir);
    };
    const mvBtn = document.createElement('button');
    mvBtn.className = 'ghost sm icon-only';
    mvBtn.title = 'Move';
    mvBtn.innerHTML = icon('folder-input', 14);
    mvBtn.onclick = () => openMoveModal([file.path]);
    const pullBtn = document.createElement('button');
    pullBtn.className = 'sm icon-only';
    pullBtn.title = 'Pull to PC (ADB)';
    pullBtn.innerHTML = icon('download', 14);
    pullBtn.onclick = () => startPull([file.path]);
    const delBtn = document.createElement('button');
    delBtn.className = 'ghost danger-ghost sm icon-only';
    delBtn.title = 'Delete permanently';
    delBtn.innerHTML = icon('trash-2', 14);
    delBtn.onclick = async () => {
      const ok = await executeDelete([file.path]);
      if (ok) {
        lfState.files = lfState.files.filter((f) => f.path !== file.path);
        lfState.selected.delete(file.path);
        const total = lfState.files.reduce((sum, f) => sum + f.size, 0);
        $('lfSummaryText').textContent = `Found ${lfState.files.length} file(s) · ${formatBytes(total)}`;
        renderLargeFiles();
      }
    };
    wrap.append(goBtn, mvBtn, pullBtn, delBtn);
    tdAct.appendChild(wrap);

    tr.append(tdCb, tdName, tdSize, tdDate, tdAct);
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
  updateLfBulkBar();
}

export async function scanLargeFiles() {
  if (lfState.scanning) return;
  lfState.scanning = true;
  lfState.hasScanned = true;
  lfState.selected.clear();
  updateLfBulkBar();
  $('lfScanBtn').disabled = true;
  $('lfSummaryText').textContent = 'Scanning device...';
  $('lfTbody').innerHTML = `<tr><td colspan="5" class="empty">Scanning...</td></tr>`;

  const scope = $('lfScopeSelect').value === 'current' ? state.currentPath : '/sdcard';
  const minMb = getLfMinMb();
  const includeAndroid = $('lfIncludeAndroid').checked ? '1' : '0';

  try {
    const q = new URLSearchParams({ path: scope, minMb: String(minMb), includeAndroid });
    const data = await apiGet(`/api/large-files?${q}`);
    lfState.files = data.files || [];
    $('lfSummaryText').textContent = `Found ${data.count} file(s) · ${data.totalHuman} (>= ${$('lfThresholdInput').value} ${$('lfUnitSelect').value})`;
    renderLargeFiles();
  } catch (e) {
    $('lfSummaryText').textContent = 'Scan error';
    $('lfTbody').innerHTML = `<tr><td colspan="5" class="error-box">${escapeHtml(e.message)}</td></tr>`;
  } finally {
    lfState.scanning = false;
    $('lfScanBtn').disabled = false;
  }
}

export function initLargeFilesEvents() {
  $('lfScanBtn').onclick = scanLargeFiles;
  $('lfSelectAllChk').onchange = (e) => {
    if (e.target.checked) lfState.files.forEach((f) => lfState.selected.add(f.path));
    else lfState.selected.clear();
    renderLargeFiles();
  };
  $('lfMoveSelBtn').onclick = () => openMoveModal(Array.from(lfState.selected));
  $('lfPullSelBtn').onclick = () => startPull(Array.from(lfState.selected));
  $('lfDeleteSelBtn').onclick = async () => {
    const targets = Array.from(lfState.selected);
    const ok = await executeDelete(targets);
    if (ok) {
      const set = new Set(targets);
      lfState.files = lfState.files.filter((f) => !set.has(f.path));
      lfState.selected.clear();
      const total = lfState.files.reduce((sum, f) => sum + f.size, 0);
      $('lfSummaryText').textContent = `Found ${lfState.files.length} file(s) · ${formatBytes(total)}`;
      renderLargeFiles();
    }
  };
  document.querySelectorAll('.lf-preset').forEach((btn) => {
    btn.onclick = () => {
      $('lfThresholdInput').value = btn.dataset.val;
      $('lfUnitSelect').value = btn.dataset.unit;
      scanLargeFiles();
    };
  });
}
