export const RENDER_BATCH = 200;
export const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;

export const STORAGE_KEYS = {
  sidebarCollapsed: 'adb_sidebar_collapsed',
  colWidths: 'adb_col_widths_v3',
  autoSizes: 'adb_auto_sizes',
  recentFolders: 'adb_recent_folders',
  destDir: 'adb_dest_dir',
};

function loadRecentFolders() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.recentFolders) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item) => item && typeof item.path === 'string' && typeof item.name === 'string')
      .slice(0, 8);
  } catch {
    return [];
  }
}

export const state = {
  currentPath: '/sdcard',
  bookmarks: [{ label: 'Internal Storage', path: '/sdcard', icon: 'hard-drive' }],
  recentFolders: loadRecentFolders(),
  entries: [],
  filtered: [],
  selected: new Set(),
  lastCheckedIdx: -1,
  sortBy: 'name',
  sortDir: 'asc',
  filter: '',
  hidden: false,
  autoSizes: localStorage.getItem(STORAGE_KEYS.autoSizes) === '1',
  viewMode: 'list',
  renderLimit: RENDER_BATCH,
  defaultDest: '',
  pollTimer: null,
  previewPath: null,
  jobsHidden: false,
  draggingPaths: [],
  mkdirParent: '/sdcard',
  mkdirCallback: null,
  moveSources: [],
  pickerPath: '/sdcard',
  confirmResolver: null,
  sidebarCollapsed: localStorage.getItem(STORAGE_KEYS.sidebarCollapsed) === '1',
  activeMainTab: 'files',
  lastResizeEnd: 0,
  lastConnected: false,
  hasCheckedInitialDevice: false,
  latestStatus: null,
  setupPollTimer: null,
};

export const lfState = {
  files: [],
  selected: new Set(),
  scanning: false,
  hasScanned: false,
};

export const $ = (id) => document.getElementById(id);
