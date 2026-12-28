import { checkAdbStatus, installPlatformTools } from '../src/adb-installer.mjs';

function checkNodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  const ok = major > 22 || (major === 22 && minor >= 5);
  return { ok, version: `v${process.versions.node}` };
}

async function checkSharp() {
  try {
    await import('sharp');
    return { ok: true, engine: 'sharp (native WebP)' };
  } catch {
    return { ok: false, engine: 'exif-only fallback (run npm install for full thumbnails)' };
  }
}

async function main() {
  console.log('=== ADB Explorer Setup Check ===');

  const node = checkNodeVersion();
  console.log(`Node.js: ${node.version} ${node.ok ? '[OK]' : '[UPDATE REQUIRED >= 22.5.0]'}`);
  if (!node.ok) {
    process.exitCode = 1;
    return;
  }

  let adb = await checkAdbStatus();
  if (!adb.available) {
    console.log('ADB not found locally — downloading official Google Android Platform-Tools...');
    try {
      adb = await installPlatformTools();
    } catch (err) {
      console.warn(`Automatic ADB download failed: ${err.message}`);
      console.warn('You can retry from inside the app Connection Setup Wizard.');
    }
  }

  if (adb.available) {
    console.log(`ADB:     ${adb.version} (${adb.source}) [OK]`);
    console.log(`Path:    ${adb.path}`);
  } else {
    console.log('ADB:     Not available [Install from Connection Setup Wizard]');
  }

  const thumbs = await checkSharp();
  console.log(`Thumbs:  ${thumbs.engine} ${thumbs.ok ? '[OK]' : '[WARN]'}`);
  console.log('================================');
}

main().catch((err) => {
  console.error('Setup failed:', err);
  process.exit(1);
});
