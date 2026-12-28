import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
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
    execFile(
      resolveAdb(),
      ['shell', cmd],
      { encoding: 'utf8', windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          err.stderr = stderr;
          return reject(err);
        }
        resolve(stdout.trim());
      }
    );
  });
}

let cachedCsrf = null;
async function getCsrfToken() {
  if (cachedCsrf) return cachedCsrf;
  const res = await fetch(`${BASE}/`);
  const html = await res.text();
  const match = html.match(/<meta\s+name="csrf-token"\s+content="([0-9a-f]{64})"/i);
  assert.ok(match, 'Expected 64-char hex CSRF token meta tag in index.html');
  cachedCsrf = match[1];
  return cachedCsrf;
}

async function postJson(pathname, body, overrideHeaders = {}) {
  const token = await getCsrfToken();
  return fetch(`${BASE}${pathname}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': token,
      ...overrideHeaders,
    },
    body: JSON.stringify(body),
  });
}

function rawHttpRequest(pathname, { method = 'GET', headers = {}, body = '' } = {}) {
  const parsed = new URL(BASE);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: pathname,
        method,
        headers,
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          data += c;
        });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function collectFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...collectFiles(full));
    else out.push(full);
  }
  return out;
}

test('GET / and modular frontend assets serve English UI, Lucide icons, security headers, and zero emojis', async () => {
  const res = await fetch(`${BASE}/`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.match(res.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);

  const html = await res.text();
  assert.match(html, /<html lang="en">/);
  assert.equal(html.includes('{{CSRF_TOKEN}}'), false, 'CSRF placeholder must be replaced');
  assert.match(html, /<meta name="csrf-token" content="[0-9a-f]{64}" \/>/);
  assert.equal(html.includes('id="mobileMenuBtn"'), true);
  assert.equal(html.includes('id="colSpacer"'), true);
  assert.equal(html.includes('id="colItems"'), true);
  assert.equal(html.includes('id="autoSizesChk"'), true);
  assert.equal(html.includes('id="sizesMenuBtn"'), true);
  assert.equal(html.includes('id="uploadMenuBtn"'), true);
  assert.equal(html.includes('id="uploadFilesInput"'), true);
  assert.equal(html.includes('id="uploadFolderInput"'), true);
  assert.equal(html.includes('id="tabFilesBtn"'), true);
  assert.equal(html.includes('id="tabLargeFilesBtn"'), true);
  assert.equal(html.includes('id="tabLogsBtn"'), true);
  assert.equal(html.includes('id="logsView"'), true);
  assert.equal(html.includes('id="headerTransfer"'), true);
  assert.equal(html.includes('id="htLabel"'), true);
  assert.equal(html.includes('id="htSpeed"'), true);
  assert.equal(html.includes('id="htElapsed"'), true);
  assert.equal(html.includes('id="htEta"'), true);
  assert.equal(html.includes('id="htBarFill"'), true);
  assert.equal(html.includes('id="largeFilesView"'), true);
  assert.equal(html.includes('id="largeFilesModal"'), false);
  assert.equal(html.includes('id="storagePie"'), true);
  assert.equal(html.includes('id="recentFolders"'), true);
  assert.equal(html.includes('id="statusPill"'), false);
  assert.equal(html.includes('id="deleteSelectedBtn"'), true);
  assert.equal(html.includes('id="dirItemCount"'), true);
  assert.equal(html.includes('data-sort="name"'), true);
  assert.equal(html.includes('data-sort="items"'), true);
  assert.equal(html.includes('data-sort="size"'), true);
  assert.equal(html.includes('data-sort="mtime"'), true);
  assert.ok(html.indexOf('id="colSpacer"') < html.indexOf('id="colActions"'));

  const controlsStart = html.indexOf('<div class="controls-bar">');
  const selectionStart = html.indexOf('<div id="selectionBar"');
  const newFolderPos = html.indexOf('id="newFolderBtn"');
  const destInputPos = html.indexOf('id="destDirInput"');
  assert.ok(newFolderPos > controlsStart && newFolderPos < selectionStart);
  assert.ok(destInputPos > controlsStart && destInputPos < selectionStart, '#destDirInput should be in .controls-bar');

  // Verify modular CSS & ESM JS assets load cleanly
  const cssRes = await fetch(`${BASE}/css/styles.css`);
  assert.equal(cssRes.status, 200);
  const css = await cssRes.text();
  assert.match(css, /\.selection-bar\s*\{[^}]*position:\s*fixed/);
  assert.equal(css.includes('appearance: none'), true);

  const iconsRes = await fetch(`${BASE}/js/icons.js`);
  assert.equal(iconsRes.status, 200);
  const iconsJs = await iconsRes.text();
  assert.equal(iconsJs.includes('LUCIDE_PATHS'), true);

  // Verify static file path traversal is blocked
  const traversal = await rawHttpRequest('/..%2fserver.mjs', {
    headers: { Host: '127.0.0.1:4321' },
  });
  assert.equal(traversal.status, 404);

  // Verify zero emojis and zero Polish UI terms across all public/, src/, and scripts/ files
  const allCodeFiles = [
    path.join(ROOT_DIR, 'server.mjs'),
    ...collectFiles(path.join(ROOT_DIR, 'src')),
    ...collectFiles(path.join(ROOT_DIR, 'scripts')),
    ...collectFiles(path.join(ROOT_DIR, 'public')),
  ];
  const polishTerms = [
    'Odśwież',
    'Zgraj',
    'Przenieś',
    'Nowy folder',
    'Ukryte pliki',
    'Rozmiar folderu',
    'Otwórz folder',
    'Pamięć główna',
  ];
  for (const file of allCodeFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const emojiMatches = content.match(/[\u2600-\u27BF]|[\uD83C-\uDBFF][\uDC00-\uDFFF]/g) || [];
    assert.equal(emojiMatches.length, 0, `Unexpected emojis in ${file}: ${emojiMatches.join(' ')}`);
    const foundPolish = polishTerms.filter((t) => content.includes(t));
    assert.deepEqual(foundPolish, [], `Unexpected Polish terms in ${file}: ${foundPolish.join(', ')}`);
  }
});

test('Security: DNS rebinding, cross-site Origin/Sec-Fetch-Site, and CSRF attacks are blocked', async () => {
  // 1. DNS rebinding via spoofed Host header
  const spoofedHost = await rawHttpRequest('/api/status', {
    headers: { Host: 'evil.attacker.example' },
  });
  assert.equal(spoofedHost.status, 403);

  // 2. Cross-site Sec-Fetch-Site header
  const crossSiteFetch = await fetch(`${BASE}/api/list?path=/sdcard`, {
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossSiteFetch.status, 403);

  // 3. Cross-origin Origin header
  const foreignOrigin = await fetch(`${BASE}/api/status`, {
    headers: { Origin: 'https://evil.attacker.example' },
  });
  assert.equal(foreignOrigin.status, 403);

  // 4. POST with text/plain Content-Type (simple CORS drive-by request)
  const token = await getCsrfToken();
  const textPlainPost = await fetch(`${BASE}/api/mkdir`, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain',
      'X-CSRF-Token': token,
    },
    body: JSON.stringify({ parentPath: '/sdcard', name: '_should_not_exist' }),
  });
  assert.equal(textPlainPost.status, 415);

  // 5. POST without CSRF token or with invalid CSRF token
  const missingCsrf = await fetch(`${BASE}/api/mkdir`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentPath: '/sdcard', name: '_should_not_exist' }),
  });
  assert.equal(missingCsrf.status, 403);

  const wrongCsrf = await fetch(`${BASE}/api/mkdir`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': '0'.repeat(64),
    },
    body: JSON.stringify({ parentPath: '/sdcard', name: '_should_not_exist' }),
  });
  assert.equal(wrongCsrf.status, 403);
});

test('Security: local path validation blocks file execution in explorer, UNC shares, and system/app folders', async () => {
  // /api/open-folder must reject files (which explorer.exe would execute!), UNC paths, and CLI flags
  const serverFile = path.join(ROOT_DIR, 'server.mjs');
  for (const unsafeOpenPath of [
    serverFile,
    '\\\\attacker.example\\share',
    '/select,C:\\Windows\\explorer.exe',
  ]) {
    const res = await postJson('/api/open-folder', { path: unsafeOpenPath });
    assert.equal(res.status, 400, `Expected 400 for unsafe open-folder path: ${unsafeOpenPath}`);
  }

  // /api/pull must reject app source dir, Windows system dirs, UNC paths, and existing files
  for (const unsafeDest of [
    ROOT_DIR,
    path.join(ROOT_DIR, 'src'),
    'C:\\Windows\\Temp',
    '\\\\attacker.example\\drop',
    serverFile,
  ]) {
    const res = await postJson('/api/pull', {
      paths: ['/sdcard/Alarms'],
      destDir: unsafeDest,
    });
    assert.equal(res.status, 400, `Expected 400 for unsafe pull destDir: ${unsafeDest}`);
  }
});

test('Security: sandboxed headers on /api/preview (SVG XSS mitigation, XML plain-text, and maxBytes truncation)', async () => {
  const tmpDir = '/sdcard/_adb_sec_preview_tmp';
  await adbShell(
    `mkdir -p -- '${tmpDir}' && ` +
      `printf '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' > '${tmpDir}/xss.svg' && ` +
      `printf '<?xml version="1.0"?><note>safe</note>' > '${tmpDir}/doc.xml' && ` +
      `head -c 3000 /dev/zero | tr '\\0' 'A' > '${tmpDir}/big.txt'`
  );

  try {
    const svgRes = await fetch(`${BASE}/api/preview?path=${encodeURIComponent(`${tmpDir}/xss.svg`)}`);
    assert.equal(svgRes.status, 200);
    assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
    const svgCsp = svgRes.headers.get('content-security-policy') || '';
    assert.match(svgCsp, /sandbox/);
    assert.match(svgCsp, /default-src 'none'/);

    const xmlRes = await fetch(`${BASE}/api/preview?path=${encodeURIComponent(`${tmpDir}/doc.xml`)}`);
    assert.equal(xmlRes.status, 200);
    assert.match(xmlRes.headers.get('content-type') || '', /^text\/plain/);

    const truncRes = await fetch(
      `${BASE}/api/preview?path=${encodeURIComponent(`${tmpDir}/big.txt`)}&maxBytes=1024`
    );
    assert.equal(truncRes.status, 200);
    assert.equal(truncRes.headers.get('x-preview-truncated'), '1');
    const truncText = await truncRes.text();
    assert.equal(truncText.length, 1024);
  } finally {
    await adbShell(`rm -rf -- '${tmpDir}'`).catch(() => {});
  }
});

test('GET /api/status reports connected Android device, bundled ADB, devices list, and sharp thumbEngine', async () => {
  const res = await fetch(`${BASE}/api/status`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.connected, true);
  assert.ok(data.device && data.device.serial);
  assert.ok(Array.isArray(data.devices) && data.devices.length >= 1);
  assert.ok(data.adb && data.adb.available === true);
  assert.equal(data.adb.source, 'bundled');
  assert.equal(data.thumbEngine, 'sharp');
  assert.ok(data.storage && data.storage.size);
  assert.ok(typeof data.defaultDest === 'string' && data.defaultDest.length > 0);
});

test('Security: ADB Connection Wizard endpoints validate inputs and enforce CSRF', async () => {
  // Missing CSRF must fail with 403
  for (const ep of ['/api/adb/pair', '/api/adb/connect', '/api/adb/disconnect', '/api/adb/select-device']) {
    const res = await fetch(`${BASE}${ep}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 403, `Expected 403 without CSRF on ${ep}`);
  }

  // Malformed hostPort / pairing code / serial must fail with 400
  for (const badAddr of ['not-an-ip', '999.1.1.1:5555', '192.168.1.1:99999', '-flag:5555', '192.168.1.1;ls:5555']) {
    const c = await postJson('/api/adb/connect', { hostPort: badAddr });
    assert.equal(c.status, 400, `Expected 400 for bad connect hostPort: ${badAddr}`);
    const d = await postJson('/api/adb/disconnect', { hostPort: badAddr });
    assert.equal(d.status, 400, `Expected 400 for bad disconnect hostPort: ${badAddr}`);
    const p = await postJson('/api/adb/pair', { hostPort: badAddr, code: '123456' });
    assert.equal(p.status, 400, `Expected 400 for bad pair hostPort: ${badAddr}`);
  }

  for (const badCode of ['12345', '1234567', 'abcdef', '']) {
    const p = await postJson('/api/adb/pair', { hostPort: '192.168.1.50:37099', code: badCode });
    assert.equal(p.status, 400, `Expected 400 for bad pairing code: ${badCode}`);
  }

  for (const badSerial of ['', '-s', 'bad serial', 'a;whoami']) {
    const s = await postJson('/api/adb/select-device', { serial: badSerial });
    assert.equal(s.status, 400, `Expected 400 for bad serial: ${badSerial}`);
  }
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

test('POST /api/mkdir and POST /api/move validate inputs, block traversal/system dirs, and move folders cleanly', async () => {
  const badNames = ['', '..', '.', 'a/b', 'a\\b', 'bad\u0000name'];
  for (const name of badNames) {
    const r = await postJson('/api/mkdir', { parentPath: '/sdcard', name });
    assert.equal(r.status, 400, `Expected 400 for invalid folder name "${name}"`);
  }

  const sysMkdir = await postJson('/api/mkdir', { parentPath: '/system', name: 'nope' });
  assert.equal(sysMkdir.status, 400);

  const tmpRoot = '/sdcard/_adb_test_suite_root';
  const tmpSub = `${tmpRoot}/sub`;
  const tmpSrc = '/sdcard/_adb_test_suite_src';

  try {
    for (const [parentPath, name] of [
      ['/sdcard', '_adb_test_suite_root'],
      [tmpRoot, 'sub'],
      ['/sdcard', '_adb_test_suite_src'],
    ]) {
      const r = await postJson('/api/mkdir', { parentPath, name });
      assert.equal(r.status, 200);
    }

    const selfMove = await postJson('/api/move', { sources: [tmpRoot], destDir: tmpSub });
    assert.equal(selfMove.status, 400);

    const sysMove = await postJson('/api/move', { sources: [tmpSrc], destDir: '/system' });
    assert.equal(sysMove.status, 400);

    const moveRes = await postJson('/api/move', { sources: [tmpSrc], destDir: tmpSub });
    assert.equal(moveRes.status, 200);
    const moveJson = await moveRes.json();
    assert.equal(moveJson.moved, 1);

    const subList = await fetch(
      `${BASE}/api/list?path=${encodeURIComponent(tmpSub)}&nocache=1`
    ).then((r) => r.json());
    assert.ok(subList.entries.some((e) => e.name === '_adb_test_suite_src'));
  } finally {
    await adbShell(`rm -rf -- '${tmpRoot}' '${tmpSrc}'`).catch(() => {});
  }
});

test('POST /api/sizes-all and GET /api/size persist folder sizes in SQLite', async () => {
  const rootRes = await postJson('/api/sizes-all', { path: '/sdcard' });
  assert.equal(rootRes.status, 200);
  const rootData = await rootRes.json();
  assert.ok(rootData.count > 0);

  const allRes = await postJson('/api/sizes-all', { path: '/sdcard/DCIM' });
  assert.equal(allRes.status, 200);
  const allData = await allRes.json();
  assert.ok(allData.count > 0);

  const list = await fetch(`${BASE}/api/list?path=/sdcard/DCIM&nocache=1`).then((r) => r.json());
  const dirs = list.entries.filter((e) => e.type === 'dir');
  assert.ok(dirs.length > 0);
  assert.ok(dirs.some((d) => typeof d.sizeHuman === 'string' && Number.isFinite(d.sizeBytes)));

  const one = await fetch(`${BASE}/api/size?path=${encodeURIComponent(dirs[0].path)}`).then((r) =>
    r.json()
  );
  assert.equal(one.cached, true);
  assert.ok(one.size);
});

test('GET /api/thumb serves WebP thumbnail via sharp with sandboxed headers and hits SQLite cache on repeat request', async () => {
  const sample = await adbShell(
    "find /sdcard/DCIM/Camera -maxdepth 1 -type f -iname '*.jpg' 2>/dev/null | head -n 1"
  );
  assert.ok(sample, 'Expected at least one JPEG in /sdcard/DCIM/Camera');
  const q = new URLSearchParams({ path: sample, size: '999', mtime: `sharp-${Date.now()}` });

  const r1 = await fetch(`${BASE}/api/thumb?${q}`);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('content-type'), 'image/webp');
  assert.equal(r1.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r1.headers.get('x-thumb-source') || '', /^sharp-/);
  const b1 = await r1.arrayBuffer();
  assert.ok(b1.byteLength > 200);

  const r2 = await fetch(`${BASE}/api/thumb?${q}`);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('x-thumb-source'), 'sqlite-hit');
});

test('GET /api/folder-counts returns item counts including empty folders and names with spaces', async () => {
  const spacedName = '_adb space count test';
  const spacedPath = `/sdcard/${spacedName}`;
  await postJson('/api/mkdir', { parentPath: '/sdcard', name: spacedName });

  try {
    const first = await fetch(`${BASE}/api/folder-counts?path=/sdcard&nocache=1`).then((r) =>
      r.json()
    );
    assert.equal(first.cached, false);
    assert.equal(typeof first.counts, 'object');
    assert.equal(typeof first.counts['/sdcard/DCIM'], 'number');
    assert.equal(first.counts[spacedPath], 0);
    assert.equal(first.counts['/sdcard/Alarms'], 0);

    const second = await fetch(`${BASE}/api/folder-counts?path=/sdcard`).then((r) => r.json());
    assert.equal(second.cached, true);
  } finally {
    await adbShell(`rm -rf -- '${spacedPath}'`).catch(() => {});
  }
});

test('POST /api/delete blocks protected paths, .. traversal, symlink aliases, and deletes a temporary folder', async () => {
  for (const protectedPath of [
    '/',
    '/sdcard',
    '/sdcard/DCIM/..',
    '/storage/self/primary',
    '/storage/emulated/0',
    '/system/app',
    '/sdcard/bad\u0000path',
  ]) {
    const res = await postJson('/api/delete', { paths: [protectedPath] });
    assert.equal(res.status, 400, `Expected 400 for protected/invalid path ${JSON.stringify(protectedPath)}`);
  }

  const tmpName = '_adb_delete_test_tmp';
  const tmpPath = `/sdcard/${tmpName}`;
  const mk = await postJson('/api/mkdir', { parentPath: '/sdcard', name: tmpName });
  assert.equal(mk.status, 200);

  const del = await postJson('/api/delete', { paths: [tmpPath] });
  assert.equal(del.status, 200);
  const delJson = await del.json();
  assert.equal(delJson.deleted, 1);

  const list = await fetch(`${BASE}/api/list?path=/sdcard&nocache=1`).then((r) => r.json());
  assert.equal(list.entries.some((e) => e.name === tmpName), false);
});

test('POST /api/upload streams files and nested folders via ADB push and blocks traversal/unsafe targets', async () => {
  const token = await getCsrfToken();
  const tmpDir = '/sdcard/_adb_upload_api_test';

  // 1. Missing CSRF on binary upload -> 403
  const noCsrf = await fetch(
    `${BASE}/api/upload?destDir=${encodeURIComponent(tmpDir)}&relPath=a.txt`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: 'payload',
    }
  );
  assert.equal(noCsrf.status, 403);

  // 2. Wrong Content-Type (CORS simple text/plain) -> 415
  const wrongCt = await fetch(
    `${BASE}/api/upload?destDir=${encodeURIComponent(tmpDir)}&relPath=a.txt`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain',
        'X-CSRF-Token': token,
      },
      body: 'payload',
    }
  );
  assert.equal(wrongCt.status, 415);

  // 3. Path traversal and system partition targets -> 400
  for (const [destDir, relPath] of [
    [tmpDir, '../../evil.txt'],
    [tmpDir, '../_escaped.txt'],
    ['/system', 'evil.so'],
    [tmpDir, 'bad\u0000name.txt'],
  ]) {
    const badRes = await fetch(
      `${BASE}/api/upload?destDir=${encodeURIComponent(destDir)}&relPath=${encodeURIComponent(relPath)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-CSRF-Token': token,
        },
        body: 'blocked',
      }
    );
    assert.equal(badRes.status, 400, `Expected 400 for dest=${destDir}, rel=${relPath}`);
  }

  // 4. Valid batch upload with nested subfolder creation + folder collision check
  try {
    const initRes = await postJson('/api/upload/init', { destDir: tmpDir, total: 1 });
    assert.equal(initRes.status, 200);
    const { jobId } = await initRes.json();
    assert.ok(jobId);

    const payload = 'Uploaded from modular ADB Explorer test suite!';
    const upRes = await fetch(
      `${BASE}/api/upload?destDir=${encodeURIComponent(tmpDir)}&relPath=${encodeURIComponent('nested/hello upload.txt')}&jobId=${encodeURIComponent(jobId)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-CSRF-Token': token,
        },
        body: payload,
      }
    );
    assert.equal(upRes.status, 200);
    const upJson = await upRes.json();
    assert.equal(upJson.ok, true);
    assert.equal(upJson.path, `${tmpDir}/nested/hello upload.txt`);
    assert.equal(upJson.bytes, Buffer.byteLength(payload));

    const onDevice = await adbShell(`cat -- '${tmpDir}/nested/hello upload.txt'`);
    assert.equal(onDevice, payload);

    // Attempting to overwrite the existing 'nested' directory with a file must return 400
    const dirCollision = await fetch(
      `${BASE}/api/upload?destDir=${encodeURIComponent(tmpDir)}&relPath=nested`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-CSRF-Token': token,
        },
        body: 'cannot-overwrite-folder',
      }
    );
    assert.equal(dirCollision.status, 400);
  } finally {
    await adbShell(`rm -rf -- '${tmpDir}'`).catch(() => {});
  }
});

test('Bulk POST /api/move and POST /api/delete handle 120 long-named files without ENAMETOOLONG', async () => {
  const srcDir = '/sdcard/_adb_bulk_long_src';
  const dstDir = '/sdcard/_adb_bulk_long_dst';
  const longPad = 'very_long_filename_segment_for_chunking_test_0123456789abcdef_';
  const fileNames = Array.from({ length: 120 }, (_, i) => `${longPad}${String(i + 1).padStart(3, '0')}.txt`);
  const srcPaths = fileNames.map((n) => `${srcDir}/${n}`);
  const dstPaths = fileNames.map((n) => `${dstDir}/${n}`);

  await adbShell(
    `rm -rf -- '${srcDir}' '${dstDir}' && mkdir -p -- '${srcDir}' '${dstDir}' && ` +
      `cd -- '${srcDir}' && for i in $(seq -w 1 120); do : > '${longPad}'"$i".txt; done`
  );

  try {
    const moveRes = await postJson('/api/move', { sources: srcPaths, destDir: dstDir });
    assert.equal(moveRes.status, 200);
    const moveData = await moveRes.json();
    assert.equal(moveData.moved, 120);

    const dstList = await fetch(`${BASE}/api/list?path=${encodeURIComponent(dstDir)}&nocache=1`).then((r) => r.json());
    assert.equal(dstList.entries.length, 120);

    const delRes = await postJson('/api/delete', { paths: dstPaths });
    assert.equal(delRes.status, 200);
    const delData = await delRes.json();
    assert.equal(delData.deleted, 120);

    const dstAfter = await fetch(`${BASE}/api/list?path=${encodeURIComponent(dstDir)}&nocache=1`).then((r) => r.json());
    assert.equal(dstAfter.entries.length, 0);
  } finally {
    await adbShell(`rm -rf -- '${srcDir}' '${dstDir}'`).catch(() => {});
  }
});

test('GET /api/logs and POST /api/logs/clear expose ring-buffer logs and enforce CSRF', async () => {
  const noCsrf = await fetch(`${BASE}/api/logs/clear`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(noCsrf.status, 403);

  const res = await fetch(`${BASE}/api/logs`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(Array.isArray(data.logs) && data.logs.length > 0);
  assert.equal(typeof data.total, 'number');

  const clearRes = await postJson('/api/logs/clear', {});
  assert.equal(clearRes.status, 200);

  const after = await fetch(`${BASE}/api/logs`).then((r) => r.json());
  assert.equal(after.logs.length, 1);
  assert.equal(after.logs[0].message, 'Logs cleared');
});

test('GET /api/jobs exposes byte-level telemetry (progress, speed, elapsed, ETA) for upload and pull jobs', async () => {
  const token = await getCsrfToken();
  const remoteDir = '/sdcard/_adb_telemetry_test';
  const remoteFile = `${remoteDir}/sample.bin`;
  const localDir = path.join(ROOT_DIR, 'downloads', '_adb_telemetry_pull');
  const payload = Buffer.alloc(64 * 1024, 0x42); // 64 KB

  try {
    // Upload job
    const initRes = await postJson('/api/upload/init', {
      destDir: remoteDir,
      total: 1,
      totalBytes: payload.length,
    });
    assert.equal(initRes.status, 200);
    const { jobId: uploadJobId } = await initRes.json();

    const upRes = await fetch(
      `${BASE}/api/upload?destDir=${encodeURIComponent(remoteDir)}&relPath=sample.bin&jobId=${encodeURIComponent(uploadJobId)}&fileBytes=${payload.length}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-CSRF-Token': token,
        },
        body: payload,
      }
    );
    assert.equal(upRes.status, 200);

    const jobsAfterUp = await fetch(`${BASE}/api/jobs`).then((r) => r.json());
    const upJob = jobsAfterUp.jobs.find((j) => j.id === uploadJobId);
    assert.ok(upJob, 'Expected upload job in /api/jobs');
    assert.equal(upJob.status, 'done');
    assert.equal(upJob.pct, 100);
    assert.equal(upJob.transferredBytes, payload.length);
    assert.equal(upJob.totalBytes, payload.length);
    assert.equal(typeof upJob.elapsedMs, 'number');
    assert.equal(typeof upJob.avgSpeedBps, 'number');
    assert.equal(upJob.etaSeconds, 0);

    // Pull job
    const pullRes = await postJson('/api/pull', {
      paths: [remoteFile],
      destDir: localDir,
      totalBytes: payload.length,
    });
    assert.equal(pullRes.status, 200);
    const { jobId: pullJobId } = await pullRes.json();

    let pullJob = null;
    for (let i = 0; i < 30; i += 1) {
      const jobsData = await fetch(`${BASE}/api/jobs`).then((r) => r.json());
      pullJob = jobsData.jobs.find((j) => j.id === pullJobId);
      if (pullJob && pullJob.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 200));
    }

    assert.ok(pullJob, 'Expected pull job in /api/jobs');
    assert.equal(pullJob.status, 'done');
    assert.equal(pullJob.pct, 100);
    assert.equal(pullJob.transferredBytes, payload.length);
    assert.equal(typeof pullJob.elapsedMs, 'number');
    assert.equal(typeof pullJob.avgSpeedBps, 'number');
    assert.equal(pullJob.etaSeconds, 0);
  } finally {
    await adbShell(`rm -rf -- '${remoteDir}'`).catch(() => {});
    fs.rmSync(localDir, { recursive: true, force: true });
  }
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
