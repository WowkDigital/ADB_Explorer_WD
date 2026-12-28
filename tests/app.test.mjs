import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4321';

function resolveAdb() {
  const candidates = [
    process.env.ADB_PATH,
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe')
      : null,
    'C:\\platform-tools\\adb.exe',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return 'adb';
}

function adbShell(cmd) {
  return new Promise((resolve, reject) => {
    execFile(resolveAdb(), ['shell', cmd], { encoding: 'utf8', windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        return reject(err);
      }
      resolve(stdout.trim());
    });
  });
}

test('GET / returns English UI with Lucide icons, zero emojis, mobile drawer, spacer column, and New folder in toolbar', async () => {
  const res = await fetch(`${BASE}/`);
  assert.equal(res.status, 200);
  const html = await res.text();

  assert.match(html, /<html lang="en">/);
  assert.equal(html.includes('LUCIDE_PATHS'), true);
  assert.equal(html.includes('id="mobileMenuBtn"'), true);
  assert.equal(html.includes('id="colSpacer"'), true);
  assert.equal(html.includes('id="colItems"'), true);
  assert.equal(html.includes('id="autoSizesChk"'), true);
  assert.equal(html.includes('id="sizesMenuBtn"'), true);
  assert.equal(html.includes('id="tabFilesBtn"'), true);
  assert.equal(html.includes('id="tabLargeFilesBtn"'), true);
  assert.equal(html.includes('id="largeFilesView"'), true);
  assert.equal(html.includes('id="largeFilesModal"'), false, 'Large files should be a dedicated tab, not a modal');
  assert.match(html, /\.selection-bar\s*\{[^}]*position:\s*fixed/);
  assert.equal(html.includes('id="deleteSelectedBtn"'), true);
  assert.equal(html.includes('id="dirItemCount"'), true);
  assert.equal(html.includes('data-sort="name"'), true);
  assert.equal(html.includes('data-sort="items"'), true);
  assert.equal(html.includes('data-sort="size"'), true);
  assert.equal(html.includes('data-sort="mtime"'), true);
  assert.equal(html.includes('empty-badge'), false, 'Should not contain Empty badge class');
  assert.ok(html.indexOf('id="colSpacer"') < html.indexOf('id="colActions"'), 'Actions column should come after colSpacer');
  assert.equal(html.includes('appearance: none'), true);

  // Confirm #newFolderBtn lives inside .controls-bar (after controls-bar open tag and before selectionBar)
  const controlsStart = html.indexOf('<div class="controls-bar">');
  const selectionStart = html.indexOf('<div id="selectionBar"');
  const newFolderPos = html.indexOf('id="newFolderBtn"');
  assert.ok(controlsStart !== -1 && selectionStart !== -1 && newFolderPos !== -1);
  assert.ok(newFolderPos > controlsStart && newFolderPos < selectionStart, '#newFolderBtn should be inside .controls-bar');

  // Ensure zero emojis
  const emojiMatches = html.match(/[\u2600-\u27BF]|[\uD83C-\uDBFF][\uDC00-\uDFFF]/g) || [];
  assert.equal(emojiMatches.length, 0, `Unexpected emojis found: ${emojiMatches.join(' ')}`);

  // Ensure no leftover Polish UI strings
  const polishTerms = ['Odśwież', 'Zgraj', 'Przenieś', 'Nowy folder', 'Ukryte pliki', 'Rozmiar folderu', 'Otwórz folder', 'Pamięć główna'];
  const foundPolish = polishTerms.filter((t) => html.includes(t));
  assert.deepEqual(foundPolish, [], `Unexpected Polish terms found: ${foundPolish.join(', ')}`);
});

test('GET /api/status reports connected Android device and storage', async () => {
  const res = await fetch(`${BASE}/api/status`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.connected, true);
  assert.ok(data.device && data.device.serial);
  assert.ok(data.storage && data.storage.size);
  assert.ok(typeof data.defaultDest === 'string' && data.defaultDest.length > 0);
});

test('GET /api/list caches /sdcard directory and respects nocache=1', async () => {
  const first = await fetch(`${BASE}/api/list?path=/sdcard&nocache=1`).then((r) => r.json());
  assert.equal(first.cached, false);
  assert.ok(Array.isArray(first.entries) && first.entries.length > 0);

  const second = await fetch(`${BASE}/api/list?path=/sdcard`).then((r) => r.json());
  assert.equal(second.cached, true);
  assert.equal(second.entries.length, first.entries.length);

  const third = await fetch(`${BASE}/api/list?path=/sdcard&nocache=1`).then((r) => r.json());
  assert.equal(third.cached, false);
});

test('POST /api/mkdir and POST /api/move validate inputs, move folders, and clean up', async () => {
  const badNames = ['', '..', '.', 'a/b', 'a\\b'];
  for (const name of badNames) {
    const r = await fetch(`${BASE}/api/mkdir`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentPath: '/sdcard', name }),
    });
    assert.equal(r.status, 400, `Expected 400 for invalid folder name "${name}"`);
  }

  const tmpRoot = '/sdcard/_adb_test_suite_root';
  const tmpSub = `${tmpRoot}/sub`;
  const tmpSrc = '/sdcard/_adb_test_suite_src';

  try {
    for (const [parentPath, name] of [
      ['/sdcard', '_adb_test_suite_root'],
      [tmpRoot, 'sub'],
      ['/sdcard', '_adb_test_suite_src'],
    ]) {
      const r = await fetch(`${BASE}/api/mkdir`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentPath, name }),
      });
      assert.equal(r.status, 200);
    }

    // Moving a folder into itself must fail with 400
    const selfMove = await fetch(`${BASE}/api/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sources: [tmpRoot], destDir: tmpSub }),
    });
    assert.equal(selfMove.status, 400);

    // Valid move
    const moveRes = await fetch(`${BASE}/api/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sources: [tmpSrc], destDir: tmpSub }),
    });
    assert.equal(moveRes.status, 200);
    const moveJson = await moveRes.json();
    assert.equal(moveJson.moved, 1);

    const subList = await fetch(`${BASE}/api/list?path=${encodeURIComponent(tmpSub)}&nocache=1`).then((r) => r.json());
    assert.ok(subList.entries.some((e) => e.name === '_adb_test_suite_src'));
  } finally {
    await adbShell(`rm -rf '${tmpRoot}' '${tmpSrc}'`).catch(() => {});
  }
});

test('POST /api/sizes-all and GET /api/size persist folder sizes in SQLite', async () => {
  const rootRes = await fetch(`${BASE}/api/sizes-all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: '/sdcard' }),
  });
  assert.equal(rootRes.status, 200);
  const rootData = await rootRes.json();
  assert.ok(rootData.count > 0);

  const allRes = await fetch(`${BASE}/api/sizes-all`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: '/sdcard/DCIM' }),
  });
  assert.equal(allRes.status, 200);
  const allData = await allRes.json();
  assert.ok(allData.count > 0);

  const list = await fetch(`${BASE}/api/list?path=/sdcard/DCIM&nocache=1`).then((r) => r.json());
  const dirs = list.entries.filter((e) => e.type === 'dir');
  assert.ok(dirs.length > 0);
  assert.ok(dirs.some((d) => typeof d.sizeHuman === 'string' && Number.isFinite(d.sizeBytes)));

  const one = await fetch(`${BASE}/api/size?path=${encodeURIComponent(dirs[0].path)}`).then((r) => r.json());
  assert.equal(one.cached, true);
  assert.ok(one.size);
});

test('GET /api/thumb serves WebP thumbnail and hits SQLite cache on repeat request', async () => {
  const sample = await adbShell("find /sdcard/DCIM/Camera -maxdepth 1 -type f -iname '*.jpg' 2>/dev/null | head -n 1");
  assert.ok(sample, 'Expected at least one JPEG in /sdcard/DCIM/Camera');
  const q = new URLSearchParams({ path: sample, size: '999', mtime: 'testsuite' });

  const r1 = await fetch(`${BASE}/api/thumb?${q}`);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('content-type'), 'image/webp');
  const b1 = await r1.arrayBuffer();
  assert.ok(b1.byteLength > 200);

  const r2 = await fetch(`${BASE}/api/thumb?${q}`);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('x-thumb-source'), 'sqlite-hit');
});

test('GET /api/folder-counts returns item counts including empty folders and names with spaces', async () => {
  const first = await fetch(`${BASE}/api/folder-counts?path=/sdcard&nocache=1`).then((r) => r.json());
  assert.equal(first.cached, false);
  assert.equal(typeof first.counts, 'object');
  assert.equal(typeof first.counts['/sdcard/DCIM'], 'number');
  assert.equal(typeof first.counts['/sdcard/Files by Google'], 'number');
  assert.equal(first.counts['/sdcard/Alarms'], 0);

  const second = await fetch(`${BASE}/api/folder-counts?path=/sdcard`).then((r) => r.json());
  assert.equal(second.cached, true);
});

test('POST /api/delete blocks protected paths and deletes a temporary folder', async () => {
  for (const protectedPath of ['/', '/sdcard']) {
    const res = await fetch(`${BASE}/api/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: [protectedPath] }),
    });
    assert.equal(res.status, 400, `Expected 400 for protected path ${protectedPath}`);
  }

  const tmpName = '_adb_delete_test_tmp';
  const tmpPath = `/sdcard/${tmpName}`;
  const mk = await fetch(`${BASE}/api/mkdir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentPath: '/sdcard', name: tmpName }),
  });
  assert.equal(mk.status, 200);

  const del = await fetch(`${BASE}/api/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths: [tmpPath] }),
  });
  assert.equal(del.status, 200);
  const delJson = await del.json();
  assert.equal(delJson.deleted, 1);

  const list = await fetch(`${BASE}/api/list?path=/sdcard&nocache=1`).then((r) => r.json());
  assert.equal(list.entries.some((e) => e.name === tmpName), false);
});

test('GET /api/large-files returns files sorted descending by size', async () => {
  const res = await fetch(`${BASE}/api/large-files?path=/sdcard&minMb=100`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(Array.isArray(data.files));
  assert.equal(typeof data.totalBytes, 'number');
  if (data.files.length > 1) {
    assert.ok(data.files[0].size >= data.files[1].size);
  }
});
