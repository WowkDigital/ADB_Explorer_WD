import { icon } from './icons.js';
import { $, STORAGE_KEYS, state } from './state.js';
import { escapeHtml } from './api.js';

let toastTimer = null;

export function showToast(msg, kind = 'ok') {
  const t = $('toast');
  t.className = `toast show ${kind === 'err' ? 'err' : 'ok'}`;
  t.innerHTML = `${icon(kind === 'ok' ? 'check' : 'x', 14)}<span>${escapeHtml(msg)}</span>`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove('show');
  }, 3200);
}

export function confirmAction({ title, message, details = '', confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    state.confirmResolver = resolve;
    $('confirmTitle').innerHTML = `${icon('alert-triangle', 16, 'warn-icon')}<span>${escapeHtml(title)}</span>`;
    $('confirmMessage').textContent = message;
    const detEl = $('confirmDetails');
    if (details) {
      detEl.textContent = details;
      detEl.style.display = 'block';
    } else {
      detEl.style.display = 'none';
    }
    const okBtn = $('confirmOkBtn');
    okBtn.textContent = confirmLabel;
    okBtn.className = danger ? 'danger sm' : 'primary sm';
    $('confirmModal').classList.add('open');
    setTimeout(() => okBtn.focus(), 20);
  });
}

export function closeConfirm(result) {
  $('confirmModal').classList.remove('open');
  if (state.confirmResolver) {
    const fn = state.confirmResolver;
    state.confirmResolver = null;
    fn(result);
  }
}

export function setMobileSidebarOpen(open) {
  $('sidebar').classList.toggle('mobile-open', open);
  $('sidebarBackdrop').classList.toggle('open', open);
}

export function applySidebarState() {
  const aside = $('sidebar');
  aside.classList.toggle('collapsed', state.sidebarCollapsed);
  const btn = $('toggleSidebarBtn');
  btn.innerHTML = icon(state.sidebarCollapsed ? 'panel-left-open' : 'panel-left-close', 16);
  btn.title = state.sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
}

export function initSidebarAndConfirmControls() {
  $('confirmOkBtn').onclick = () => closeConfirm(true);
  $('confirmCancelBtn').onclick = () => closeConfirm(false);
  $('confirmCloseBtn').onclick = () => closeConfirm(false);
  $('confirmModal').onclick = (e) => {
    if (e.target === $('confirmModal')) closeConfirm(false);
  };

  $('mobileMenuBtn').onclick = () => {
    const next = !$('sidebar').classList.contains('mobile-open');
    setMobileSidebarOpen(next);
  };
  $('sidebarBackdrop').onclick = () => setMobileSidebarOpen(false);

  applySidebarState();
  $('toggleSidebarBtn').onclick = () => {
    if (window.innerWidth <= 820) {
      setMobileSidebarOpen(false);
      return;
    }
    state.sidebarCollapsed = !state.sidebarCollapsed;
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, state.sidebarCollapsed ? '1' : '0');
    applySidebarState();
  };
}

export function initColumnResizers() {
  const colMap = {
    name: { el: $('colName'), min: 180 },
    items: { el: $('colItems'), min: 64 },
    size: { el: $('colSize'), min: 80 },
    date: { el: $('colDate'), min: 110 },
  };

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.colWidths) || '{}');
    for (const [key, val] of Object.entries(saved)) {
      const cfg = colMap[key];
      if (cfg && Number.isFinite(val) && val >= cfg.min) {
        cfg.el.style.width = `${Math.round(val)}px`;
      }
    }
  } catch {
    // ignore invalid localStorage data
  }

  const saveColWidths = () => {
    const out = {};
    for (const [key, cfg] of Object.entries(colMap)) {
      const w = parseFloat(cfg.el.style.width);
      if (Number.isFinite(w)) out[key] = Math.round(w);
    }
    localStorage.setItem(STORAGE_KEYS.colWidths, JSON.stringify(out));
  };

  document.querySelectorAll('.col-resizer').forEach((handle) => {
    handle.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const key = handle.dataset.resize;
      const cfg = colMap[key];
      const th = handle.parentElement;
      if (!cfg || !th) return;

      const startX = ev.clientX;
      const startWidth = th.getBoundingClientRect().width;
      handle.classList.add('active');
      document.body.classList.add('resizing-cols');

      const onMove = (moveEv) => {
        const delta = moveEv.clientX - startX;
        const next = Math.max(cfg.min, Math.round(startWidth + delta));
        cfg.el.style.width = `${next}px`;
      };
      const onUp = () => {
        state.lastResizeEnd = Date.now();
        handle.classList.remove('active');
        document.body.classList.remove('resizing-cols');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        saveColWidths();
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  });
}
