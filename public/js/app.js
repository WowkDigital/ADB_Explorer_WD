import { icon } from './icons.js';
import { $, lfState, state } from './state.js';
import {
  closeConfirm,
  initColumnResizers,
  initSidebarAndConfirmControls,
  setMobileSidebarOpen,
} from './ui.js';
import { openFolder, pollJobs, registerOpenRemoteFolderHandler } from './jobs-drawer.js';
import {
  closeUploadMenu,
  initUploadEvents,
  registerUploadCompleteHandler,
} from './upload.js';
import {
  closeMkdirModal,
  closeMoveModal,
  closePreview,
  initModalEvents,
  registerFsChangeHandler,
  stepPreview,
} from './modals.js';
import {
  closeSetupWizard,
  initSetupWizardEvents,
  openSetupWizard,
  registerDeviceConnectedHandler,
} from './setup-wizard.js';
import {
  closeSizesMenu,
  fetchStatus,
  initFilesViewEvents,
  loadDir,
  loadSidebarBookmarks,
  registerTabSwitchCallback,
  updateSelectionBar,
} from './files-view.js';
import {
  initLargeFilesEvents,
  registerLargeFilesTabSwitch,
  scanLargeFiles,
} from './large-files.js';

function hydrateStaticIcons() {
  $('mobileMenuBtn').innerHTML = icon('menu', 18);
  $('brandBox').innerHTML = `${icon('smartphone', 18)}<span>ADB Explorer</span>`;
  $('tabFilesBtn').innerHTML = `${icon('folder', 14)}<span>Files</span>`;
  $('tabLargeFilesBtn').innerHTML = `${icon('database', 14)}<span>Large files</span>`;
  $('setupBtn').innerHTML = `${icon('plug', 14)}<span>Connect</span>`;
  $('refreshBtn').innerHTML = `${icon('refresh-cw', 14)}<span>Refresh</span>`;
  $('openDestBtn').innerHTML = `${icon('folder-open', 14)}<span class="bm-label">Open folder</span>`;
  $('upBtn').innerHTML = `${icon('arrow-up', 14)}<span>Up</span>`;
  $('newFolderBtn').innerHTML = `${icon('folder-plus', 14)}<span>New folder</span>`;
  $('uploadMenuBtn').innerHTML = `${icon('upload', 14)}<span>Upload</span>${icon('chevron-down', 13)}`;
  $('uploadFilesBtn').innerHTML = `${icon('upload', 14)}<span>Upload files</span>`;
  $('uploadFolderBtn').innerHTML = `${icon('folder-up', 14)}<span>Upload folder</span>`;
  $('searchWrap').insertAdjacentHTML('afterbegin', icon('search', 14));
  $('sortDirBtn').innerHTML = icon('arrow-up-narrow-wide', 15);
  $('viewListBtn').innerHTML = `${icon('list', 14)}<span>List</span>`;
  $('viewGalleryBtn').innerHTML = `${icon('layout-grid', 14)}<span>Gallery</span>`;
  $('sizesMenuBtn').innerHTML = `${icon('calculator', 14)}<span>Sizes</span><span id="autoDot" class="auto-dot"></span>${icon('chevron-down', 13)}`;
  $('allSizesBtn').innerHTML = `${icon('calculator', 14)}<span>All subfolders</span>`;
  $('dirSizeBtn').innerHTML = `${icon('hard-drive', 14)}<span>Current folder</span>`;
  $('lfScanBtn').innerHTML = `${icon('search', 14)}<span>Scan</span>`;
  $('lfMoveSelBtn').innerHTML = `${icon('folder-input', 13)}<span>Move</span>`;
  $('lfPullSelBtn').innerHTML = `${icon('download', 13)}<span>Pull</span>`;
  $('lfDeleteSelBtn').innerHTML = `${icon('trash-2', 13)}<span>Delete</span>`;
  $('moveSelectedBtn').innerHTML = `${icon('folder-input', 14)}<span>Move</span>`;
  $('pullSelectedBtn').innerHTML = `${icon('download', 14)}<span>Pull selected</span>`;
  $('deleteSelectedBtn').innerHTML = `${icon('trash-2', 14)}<span>Delete</span>`;
  $('autoSizesChk').checked = state.autoSizes;
  $('autoDot').classList.toggle('on', state.autoSizes);
  $('modalPrevBtn').innerHTML = `${icon('chevron-left', 14)}<span>Prev</span>`;
  $('modalNextBtn').innerHTML = `<span>Next</span>${icon('chevron-right', 14)}`;
  $('modalMoveBtn').innerHTML = `${icon('folder-input', 14)}<span>Move</span>`;
  $('modalPullBtn').innerHTML = icon('download', 14);
  $('modalDeleteBtn').innerHTML = icon('trash-2', 14);
  $('modalCloseBtn').innerHTML = icon('x', 15);
  $('mkdirCloseBtn').innerHTML = icon('x', 15);
  $('moveCloseBtn').innerHTML = icon('x', 15);
  $('confirmCloseBtn').innerHTML = icon('x', 15);
  $('pickerUpBtn').innerHTML = icon('arrow-up', 14);
  $('pickerNewFolderBtn').innerHTML = `${icon('folder-plus', 14)}<span>New folder</span>`;
  $('moveConfirmBtn').innerHTML = `${icon('folder-input', 14)}<span>Move here</span>`;
}

function switchMainTab(tab) {
  state.activeMainTab = tab;
  const isFiles = tab === 'files';
  $('tabFilesBtn').classList.toggle('active', isFiles);
  $('tabFilesBtn').setAttribute('aria-selected', String(isFiles));
  $('tabLargeFilesBtn').classList.toggle('active', !isFiles);
  $('tabLargeFilesBtn').setAttribute('aria-selected', String(!isFiles));
  $('filesView').classList.toggle('active', isFiles);
  $('largeFilesView').classList.toggle('active', !isFiles);
  if (isFiles) {
    updateSelectionBar();
  } else {
    $('selectionBar').classList.remove('show');
    if (!lfState.hasScanned && !lfState.scanning) {
      scanLargeFiles();
    }
  }
}

hydrateStaticIcons();
initSidebarAndConfirmControls();
initColumnResizers();
initModalEvents();
initUploadEvents();
initSetupWizardEvents();
initFilesViewEvents();
initLargeFilesEvents();

registerTabSwitchCallback(switchMainTab);
registerLargeFilesTabSwitch(switchMainTab);
registerDeviceConnectedHandler(async () => {
  await loadSidebarBookmarks(true);
  await loadDir(state.currentPath || '/sdcard', true);
});
registerOpenRemoteFolderHandler((remoteDir) => {
  switchMainTab('files');
  loadDir(remoteDir || '/sdcard', true);
});
const refreshAfterFsChange = async ({ refreshBookmarks = false, skipReloadDir = false } = {}) => {
  if (refreshBookmarks) {
    await loadSidebarBookmarks(true);
  }
  if (!skipReloadDir) {
    await loadDir(state.currentPath, true);
  }
};
registerFsChangeHandler(refreshAfterFsChange);
registerUploadCompleteHandler(refreshAfterFsChange);

$('tabFilesBtn').onclick = () => switchMainTab('files');
$('tabLargeFilesBtn').onclick = () => switchMainTab('large-files');
$('setupBtn').onclick = () => openSetupWizard('usb');
$('statusPill').onclick = () => openSetupWizard('usb');
$('statusPill').onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    openSetupWizard('usb');
  }
};

$('refreshBtn').onclick = () => {
  fetchStatus();
  loadSidebarBookmarks(true);
  loadDir(state.currentPath, true);
};

$('openDestBtn').onclick = () => openFolder($('destDirInput').value.trim() || state.defaultDest);
$('closeDrawerBtn').onclick = () => {
  state.jobsHidden = true;
  $('drawer').classList.add('hidden');
};

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if ($('uploadMenu').classList.contains('open')) return closeUploadMenu();
    if ($('sizesMenu').classList.contains('open')) return closeSizesMenu();
    if ($('sidebar').classList.contains('mobile-open')) return setMobileSidebarOpen(false);
    if ($('confirmModal').classList.contains('open')) return closeConfirm(false);
    if ($('setupModal').classList.contains('open')) return closeSetupWizard();
    if ($('mkdirModal').classList.contains('open')) return closeMkdirModal();
    if ($('moveModal').classList.contains('open')) return closeMoveModal();
    if (state.previewPath) return closePreview();
  }
  if (!state.previewPath || $('confirmModal').classList.contains('open')) return;
  if (e.key === 'ArrowLeft') stepPreview(-1);
  else if (e.key === 'ArrowRight') stepPreview(1);
});

// Init
fetchStatus();
loadSidebarBookmarks(false);
loadDir('/sdcard');
pollJobs();
