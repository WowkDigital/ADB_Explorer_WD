import { icon } from './icons.js';
import { $, state } from './state.js';
import { apiGet, apiPost, escapeHtml } from './api.js';
import { showToast } from './ui.js';

let onDeviceConnectedHandler = () => {};

export function registerDeviceConnectedHandler(fn) {
  onDeviceConnectedHandler = fn;
}

function setSetupTab(tab) {
  const isUsb = tab === 'usb';
  $('setupTabUsbBtn').classList.toggle('active', isUsb);
  $('setupTabUsbBtn').setAttribute('aria-selected', String(isUsb));
  $('setupTabWifiBtn').classList.toggle('active', !isUsb);
  $('setupTabWifiBtn').setAttribute('aria-selected', String(!isUsb));
  $('setupPaneUsb').classList.toggle('active', isUsb);
  $('setupPaneWifi').classList.toggle('active', !isUsb);
}

function setWifiResult(msg, kind = 'ok') {
  const el = $('wifiResultMsg');
  if (!msg) {
    el.style.display = 'none';
    el.textContent = '';
    return;
  }
  el.className = `wifi-result ${kind === 'err' ? 'err' : 'ok'}`;
  el.textContent = msg;
  el.style.display = 'block';
}

function setStepState(stepId, iconId, mode, fallbackNumber) {
  const el = $(stepId);
  const ic = $(iconId);
  el.classList.remove('done', 'warn', 'active');
  if (mode === 'done') {
    el.classList.add('done');
    ic.innerHTML = icon('check', 13);
  } else if (mode === 'warn') {
    el.classList.add('warn');
    ic.innerHTML = icon('alert-triangle', 13);
  } else if (mode === 'active') {
    el.classList.add('active');
    ic.textContent = String(fallbackNumber);
  } else {
    ic.textContent = String(fallbackNumber);
  }
}

async function pollWizardStatus() {
  try {
    const data = await apiGet('/api/status');
    const wasConnected = state.lastConnected;
    state.latestStatus = data;
    state.lastConnected = Boolean(data.connected);
    updateSetupWizardFromStatus(data);
    if (!wasConnected && data.connected) {
      onDeviceConnectedHandler(data);
    }
  } catch {
    // Keep polling quietly while wizard is open
  }
}

function startSetupPolling() {
  stopSetupPolling();
  state.setupPollTimer = setInterval(() => {
    if ($('setupModal').classList.contains('open')) {
      pollWizardStatus();
    } else {
      stopSetupPolling();
    }
  }, 1500);
}

function stopSetupPolling() {
  if (state.setupPollTimer) {
    clearInterval(state.setupPollTimer);
    state.setupPollTimer = null;
  }
}

export function openSetupWizard(defaultTab = 'usb') {
  setSetupTab(defaultTab);
  $('setupModal').classList.add('open');
  if (state.latestStatus) {
    updateSetupWizardFromStatus(state.latestStatus);
  }
  pollWizardStatus();
  startSetupPolling();
}

export function closeSetupWizard() {
  $('setupModal').classList.remove('open');
  stopSetupPolling();
}

function renderDevicesList(devices, activeSerial) {
  const box = $('setupDevicesBox');
  const list = $('setupDevicesList');
  if (!Array.isArray(devices) || devices.length === 0) {
    box.style.display = 'none';
    list.innerHTML = '';
    return;
  }

  box.style.display = 'flex';
  list.innerHTML = '';

  for (const dev of devices) {
    const row = document.createElement('div');
    const isActive = dev.serial === activeSerial;
    row.className = 'setup-device-row' + (isActive ? ' active' : '');

    const info = document.createElement('div');
    info.className = 'setup-device-info';
    const transportIcon = dev.transport === 'wifi' ? 'wifi' : 'usb';
    const transportLabel = dev.transport === 'wifi' ? 'Wi-Fi' : 'USB';
    const pillClass = dev.state === 'device' ? 'ok' : dev.state === 'unauthorized' ? 'warn' : 'err';
    info.innerHTML = `
      <span class="transport-badge">${icon(transportIcon, 11)}<span>${transportLabel}</span></span>
      <strong>${escapeHtml(dev.model || dev.serial)}</strong>
      <span class="setup-device-meta">${escapeHtml(dev.serial)}</span>
      <span class="pill ${pillClass}"><span class="dot"></span><span>${escapeHtml(dev.state)}</span></span>
    `;

    const actions = document.createElement('div');
    actions.className = 'row-actions';

    if (dev.state === 'device') {
      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = isActive ? 'primary sm' : 'sm';
      useBtn.disabled = isActive;
      useBtn.textContent = isActive ? 'Active' : 'Use';
      useBtn.onclick = async () => {
        try {
          await apiPost('/api/adb/select-device', { serial: dev.serial });
          showToast(`Switched to ${dev.model || dev.serial}`, 'ok');
          await pollWizardStatus();
          onDeviceConnectedHandler(state.latestStatus);
        } catch (e) {
          showToast(e.message, 'err');
        }
      };
      actions.appendChild(useBtn);
    }

    if (dev.transport === 'wifi') {
      const discBtn = document.createElement('button');
      discBtn.type = 'button';
      discBtn.className = 'ghost danger-ghost sm';
      discBtn.textContent = 'Disconnect';
      discBtn.onclick = async () => {
        try {
          await apiPost('/api/adb/disconnect', { hostPort: dev.serial });
          showToast(`Disconnected ${dev.serial}`, 'ok');
          await pollWizardStatus();
        } catch (e) {
          showToast(e.message, 'err');
        }
      };
      actions.appendChild(discBtn);
    }

    row.append(info, actions);
    list.appendChild(row);
  }
}

export function updateSetupWizardFromStatus(data) {
  if (!data) return;

  const adbAvailable = Boolean(data.adb && data.adb.available);
  const devices = Array.isArray(data.devices) ? data.devices : [];
  const activeDevice = data.device || null;
  const connected = Boolean(data.connected && activeDevice);
  const isUnauthorized = Boolean(
    activeDevice && activeDevice.state === 'unauthorized'
  );

  // Banner
  const banner = $('setupStatusBanner');
  const bannerActions = $('setupBannerActions');
  banner.classList.remove('ok', 'warn', 'err');
  bannerActions.innerHTML = '';

  if (!adbAvailable) {
    banner.classList.add('err');
    $('setupBannerIcon').innerHTML = icon('circle-alert', 20);
    $('setupBannerTitle').textContent = 'ADB Platform-Tools not installed';
    $('setupBannerSub').textContent =
      'Click "Install ADB Platform-Tools" below to download official Google binaries automatically.';
  } else if (connected) {
    banner.classList.add('ok');
    $('setupBannerIcon').innerHTML = icon('check-circle-2', 20);
    $('setupBannerTitle').textContent = `Connected: ${activeDevice.model || activeDevice.serial}`;
    const transportText = activeDevice.transport === 'wifi' ? 'Wi-Fi' : 'USB';
    $('setupBannerSub').textContent = `${activeDevice.serial} · ${transportText} · Ready to browse files`;
  } else if (isUnauthorized) {
    banner.classList.add('warn');
    $('setupBannerIcon').innerHTML = icon('shield-check', 20);
    $('setupBannerTitle').textContent = 'Authorization required on your phone';
    $('setupBannerSub').textContent =
      'Unlock your phone and tap "Allow" on the "Allow USB debugging?" dialog.';
  } else {
    banner.classList.add('warn');
    $('setupBannerIcon').innerHTML = icon('cable', 20);
    $('setupBannerTitle').textContent = 'Waiting for an Android device';
    $('setupBannerSub').textContent =
      'Follow the USB steps below or switch to Wireless (Wi-Fi) debugging.';
  }

  // Footer button label
  $('setupDoneBtn').textContent = connected ? 'Start browsing' : 'Close';

  // Detected devices strip
  renderDevicesList(devices, data.activeSerial);

  // Step 1: ADB engine
  if (adbAvailable) {
    setStepState('stepAdb', 'stepAdbIcon', 'done', 1);
    const srcLabel = data.adb.source ? ` (${data.adb.source})` : '';
    $('stepAdbDesc').textContent = `${data.adb.version || 'ADB ready'}${srcLabel}`;
    $('stepAdbActions').style.display = 'none';
  } else {
    setStepState('stepAdb', 'stepAdbIcon', 'warn', 1);
    $('stepAdbDesc').textContent =
      data.adb?.error || 'ADB executable was not found on this machine.';
    $('stepAdbActions').style.display = 'flex';
  }

  // Steps 2-4
  if (!adbAvailable) {
    setStepState('stepDevOpts', 'stepDevOptsIcon', 'pending', 2);
    setStepState('stepCable', 'stepCableIcon', 'pending', 3);
    setStepState('stepAuth', 'stepAuthIcon', 'pending', 4);
  } else if (connected) {
    setStepState('stepDevOpts', 'stepDevOptsIcon', 'done', 2);
    setStepState('stepCable', 'stepCableIcon', 'done', 3);
    setStepState('stepAuth', 'stepAuthIcon', 'done', 4);
    $('stepAuthDesc').textContent = 'This computer is authorized and ready for file transfers.';
  } else if (isUnauthorized) {
    setStepState('stepDevOpts', 'stepDevOptsIcon', 'done', 2);
    setStepState('stepCable', 'stepCableIcon', 'done', 3);
    setStepState('stepAuth', 'stepAuthIcon', 'warn', 4);
    $('stepAuthDesc').textContent =
      'Your phone is plugged in, waiting for you to tap "Allow" on the "Allow USB debugging?" prompt.';
  } else {
    setStepState('stepDevOpts', 'stepDevOptsIcon', 'active', 2);
    setStepState('stepCable', 'stepCableIcon', 'active', 3);
    setStepState('stepAuth', 'stepAuthIcon', 'pending', 4);
    $('stepAuthDesc').textContent =
      'Unlock your phone screen, check "Always allow from this computer", and tap "Allow".';
  }

  // USB -> Wi-Fi button availability
  const hasUsbAuthorized = devices.some((d) => d.state === 'device' && d.transport === 'usb');
  $('enableWifiBtn').disabled = !hasUsbAuthorized;
}

export function initSetupWizardEvents() {
  $('setupModalTitle').innerHTML = `${icon('plug', 16)}<span>ADB Connection Setup</span>`;
  $('setupCloseBtn').innerHTML = icon('x', 15);
  $('setupTabUsbBtn').innerHTML = `${icon('usb', 14)}<span>USB Cable</span>`;
  $('setupTabWifiBtn').innerHTML = `${icon('wifi', 14)}<span>Wireless (Wi-Fi)</span>`;
  $('setupInstallAdbBtn').innerHTML = `${icon('download', 14)}<span>Install ADB Platform-Tools</span>`;
  $('setupReconnectBtn').innerHTML = `${icon('refresh-cw', 13)}<span>Re-trigger prompt</span>`;
  $('setupRestartAdbBtn').innerHTML = `${icon('terminal', 13)}<span>Restart ADB server</span>`;
  $('wifiCard1Title').innerHTML = `${icon('wifi', 15)}<span>Wireless Debugging (Android 11+, no cable)</span>`;
  $('wifiCard2Title').innerHTML = `${icon('radio', 15)}<span>Switch USB Device to Wi-Fi (port 5555)</span>`;
  $('wifiPairBtn').innerHTML = `${icon('shield-check', 13)}<span>Pair</span>`;
  $('wifiConnBtn').innerHTML = `${icon('plug', 13)}<span>Connect</span>`;
  $('enableWifiBtn').innerHTML = `${icon('wifi', 13)}<span>Switch to Wi-Fi</span>`;

  $('setupTabUsbBtn').onclick = () => setSetupTab('usb');
  $('setupTabWifiBtn').onclick = () => setSetupTab('wifi');
  $('setupCloseBtn').onclick = closeSetupWizard;
  $('setupDoneBtn').onclick = closeSetupWizard;
  $('setupModal').onclick = (e) => {
    if (e.target === $('setupModal')) closeSetupWizard();
  };

  $('setupInstallAdbBtn').onclick = async () => {
    const btn = $('setupInstallAdbBtn');
    btn.disabled = true;
    btn.innerHTML = `${icon('download', 14)}<span>Downloading...</span>`;
    try {
      const data = await apiPost('/api/adb/install', {});
      if (data.ok) {
        showToast('ADB Platform-Tools installed!', 'ok');
      } else {
        showToast(data.adb?.error || 'ADB install failed', 'err');
      }
      await pollWizardStatus();
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${icon('download', 14)}<span>Install ADB Platform-Tools</span>`;
    }
  };

  $('setupReconnectBtn').onclick = async () => {
    const btn = $('setupReconnectBtn');
    btn.disabled = true;
    try {
      await apiPost('/api/adb/reconnect', {});
      showToast('Reconnect sent — check your phone screen', 'ok');
      setTimeout(pollWizardStatus, 400);
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('setupRestartAdbBtn').onclick = async () => {
    const btn = $('setupRestartAdbBtn');
    btn.disabled = true;
    try {
      await apiPost('/api/adb/restart', {});
      showToast('ADB server restarted', 'ok');
      setTimeout(pollWizardStatus, 600);
    } catch (e) {
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('wifiPairForm').onsubmit = async (ev) => {
    ev.preventDefault();
    const hostPort = $('wifiPairAddr').value.trim();
    const code = $('wifiPairCode').value.trim();
    if (!hostPort || !code) {
      setWifiResult('Enter both pairing IP:port and the 6-digit code.', 'err');
      return;
    }
    const btn = $('wifiPairBtn');
    btn.disabled = true;
    setWifiResult('Pairing...', 'ok');
    try {
      const data = await apiPost('/api/adb/pair', { hostPort, code });
      setWifiResult(data.output || 'Paired successfully!', 'ok');
      showToast('Device paired!', 'ok');
      await pollWizardStatus();
    } catch (e) {
      setWifiResult(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('wifiConnForm').onsubmit = async (ev) => {
    ev.preventDefault();
    const hostPort = $('wifiConnAddr').value.trim();
    if (!hostPort) {
      setWifiResult('Enter the wireless connection IP:port.', 'err');
      return;
    }
    const btn = $('wifiConnBtn');
    btn.disabled = true;
    setWifiResult('Connecting...', 'ok');
    try {
      const data = await apiPost('/api/adb/connect', { hostPort });
      setWifiResult(data.output || `Connected to ${hostPort}`, 'ok');
      showToast(`Connected to ${hostPort}`, 'ok');
      await pollWizardStatus();
    } catch (e) {
      setWifiResult(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };

  $('enableWifiBtn').onclick = async () => {
    const btn = $('enableWifiBtn');
    btn.disabled = true;
    setWifiResult('Enabling TCP/IP port 5555 on USB device...', 'ok');
    try {
      const data = await apiPost('/api/adb/enable-wifi', {});
      const msg = data.output || `Connected wirelessly to ${data.hostPort}`;
      setWifiResult(`${msg} — you can now unplug the USB cable.`, 'ok');
      $('wifiConnAddr').value = data.hostPort || '';
      showToast(`Connected via Wi-Fi (${data.hostPort})`, 'ok');
      await pollWizardStatus();
    } catch (e) {
      setWifiResult(e.message, 'err');
      showToast(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };
}
