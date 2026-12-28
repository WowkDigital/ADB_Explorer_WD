import { test, expect } from '@playwright/test';

test.describe('ADB Explorer E2E', () => {
  test('loads connected device, dynamic bookmarks, and /sdcard table with zero JS errors', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
    });

    await page.goto('/');
    await expect(page.locator('#setupBtn.conn-ok')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('#connectDot')).toBeVisible();
    await expect(page.locator('#fileTbody tr').first()).toBeVisible({ timeout: 10_000 });

    const bmCount = await page.locator('#bookmarks .bm').count();
    expect(bmCount).toBeGreaterThan(1);

    // Storage SVG pie chart with short text (no "Storage:" / "free")
    await expect(page.locator('#storagePie')).toBeVisible();
    const stText = await page.locator('#storageText').innerText();
    expect(stText).toMatch(/\S+\s*\/\s*\S+/);
    expect(stText.toLowerCase()).not.toContain('free');
    expect(stText.toLowerCase()).not.toContain('storage');

    // Local destination input lives in .controls-bar, not inside #sidebar
    expect(await page.locator('.controls-bar #destDirInput').count()).toBe(1);
    expect(await page.locator('#sidebar #destDirInput').count()).toBe(0);

    await expect(page.locator('th[data-sort="name"]')).toBeVisible();
    await expect(page.locator('th[data-sort="items"]')).toBeVisible();
    await expect(page.locator('th[data-sort="size"]')).toBeVisible();
    await expect(page.locator('th[data-sort="mtime"]')).toBeVisible();
    await expect(page.locator('#filesView th.col-actions')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('desktop sidebar collapses to icons and mobile drawer opens cleanly', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#sidebar')).toBeVisible();

    await page.locator('#toggleSidebarBtn').click();
    await expect(page.locator('#sidebar')).toHaveClass(/collapsed/);
    await expect.poll(async () => (await page.locator('#sidebar').boundingBox()).width).toBeLessThanOrEqual(60);

    await page.locator('#toggleSidebarBtn').click();
    await expect(page.locator('#sidebar')).not.toHaveClass(/collapsed/);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#mobileMenuBtn')).toBeVisible();
    await page.locator('#mobileMenuBtn').click();
    await expect(page.locator('#sidebar')).toHaveClass(/mobile-open/);
    await expect(page.locator('#sidebarBackdrop')).toHaveClass(/open/);

    await page.waitForTimeout(250);
    const mobileBox = await page.locator('#sidebar').boundingBox();
    expect(mobileBox.x).toBeGreaterThanOrEqual(-1);

    await page.locator('#sidebarBackdrop').click({ position: { x: 350, y: 400 } });
    await expect(page.locator('#sidebar')).not.toHaveClass(/mobile-open/);
  });

  test('supports column sorting, column resize, and zero layout shift when selecting rows', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#fileTbody tr').first()).toBeVisible({ timeout: 10_000 });

    await page.locator('th[data-sort="items"]').click();
    await expect(page.locator('th[data-sort="items"]')).toHaveClass(/active/);

    const nameHeader = page.locator('th[data-col="name"]');
    const beforeWidth = (await nameHeader.boundingBox()).width;
    const resizer = page.locator('.col-resizer[data-resize="name"]');
    const rBox = await resizer.boundingBox();
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(rBox.x + rBox.width / 2 + 45, rBox.y + rBox.height / 2, { steps: 5 });
    await page.mouse.up();
    const afterWidth = (await nameHeader.boundingBox()).width;
    expect(afterWidth - beforeWidth).toBeGreaterThanOrEqual(25);

    const firstRow = page.locator('#fileTbody tr').first();
    const yBefore = (await firstRow.boundingBox()).y;
    await firstRow.locator('input[type="checkbox"]').check();
    await expect(page.locator('#selectionBar')).toHaveClass(/show/);
    const yAfter = (await firstRow.boundingBox()).y;
    expect(Math.abs(yAfter - yBefore)).toBeLessThan(1);

    await page.locator('#clearSelBtn').click();
    await expect(page.locator('#selectionBar')).not.toHaveClass(/show/);
  });

  test('sizes dropdown opens and toggles Auto sizes indicator', async ({ page }) => {
    await page.goto('/');
    await page.locator('#sizesMenuBtn').click();
    await expect(page.locator('#sizesMenu')).toHaveClass(/open/);
    await expect(page.locator('#allSizesBtn')).toBeVisible();
    await expect(page.locator('#dirSizeBtn')).toBeVisible();

    const chk = page.locator('#autoSizesChk');
    const wasChecked = await chk.isChecked();
    await chk.click();
    if (!wasChecked) {
      await expect(page.locator('#autoDot')).toHaveClass(/on/);
    } else {
      await expect(page.locator('#autoDot')).not.toHaveClass(/on/);
    }
    // Restore previous state
    await chk.click();
  });

  test('gallery view renders cached image thumbnails', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#fileTbody tr').first()).toBeVisible({ timeout: 10_000 });

    await page.locator('#bookmarks .bm', { hasText: 'DCIM' }).click();
    await expect(page.locator('#breadcrumbs')).toContainText('DCIM');
    await page.locator('#fileTbody .entry-link').filter({ hasText: /^Camera$/ }).click();
    await expect(page.locator('#breadcrumbs')).toContainText('Camera');
    await expect(page.locator('#fileTbody tr').first()).toBeVisible({ timeout: 15_000 });

    await page.locator('#viewGalleryBtn').click();
    const firstImg = page.locator('.g-card img').first();
    await expect(firstImg).toBeAttached({ timeout: 15_000 });
    await page.waitForFunction(() => {
      const img = document.querySelector('.g-card img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    }, { timeout: 25_000 });
  });

  test('large files opens as a dedicated tab instead of a modal and scans cleanly', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#largeFilesModal')).toHaveCount(0);

    await page.locator('#tabLargeFilesBtn').click();
    await expect(page.locator('#largeFilesView')).toBeVisible();
    await expect(page.locator('#filesView')).toBeHidden();

    await page.locator('button.lf-preset[data-val="100"]').click();
    await expect(page.locator('#lfSummaryText')).toContainText(/Found \d+ file/, { timeout: 30_000 });

    await page.locator('#tabFilesBtn').click();
    await expect(page.locator('#filesView')).toBeVisible();
    await expect(page.locator('#largeFilesView')).toBeHidden();
  });

  test('creates and deletes a temporary folder with confirmation modal', async ({ page }) => {
    const tmpName = '_pw_e2e_tmp';
    await page.goto('/');
    await expect(page.locator('#fileTbody tr').first()).toBeVisible({ timeout: 10_000 });

    await page.locator('#newFolderBtn').click();
    await expect(page.locator('#mkdirModal')).toHaveClass(/open/);
    await page.locator('#mkdirNameInput').fill(tmpName);
    await page.locator('#mkdirSubmitBtn').click();

    const row = page.locator('#fileTbody tr', { hasText: tmpName });
    await expect(row).toBeVisible({ timeout: 10_000 });

    await row.locator('button[aria-label="Delete"]').click();
    await expect(page.locator('#confirmModal')).toHaveClass(/open/);
    await page.locator('#confirmOkBtn').click();

    await expect(row).toHaveCount(0, { timeout: 10_000 });
  });

  test('uploads a file from PC to the device with confirmation and shows completed Upload job', async ({ page }) => {
    const fileName = '_pw_uploaded_note.txt';
    await page.goto('/');
    await expect(page.locator('#fileTbody tr').first()).toBeVisible({ timeout: 10_000 });

    await page.locator('#uploadMenuBtn').click();
    await expect(page.locator('#uploadMenu')).toHaveClass(/open/);
    await expect(page.locator('#uploadFilesBtn')).toBeVisible();
    await expect(page.locator('#uploadFolderBtn')).toBeVisible();

    await page.locator('#uploadFilesInput').setInputFiles({
      name: fileName,
      mimeType: 'text/plain',
      buffer: Buffer.from('Playwright E2E ADB upload verification'),
    });

    await expect(page.locator('#confirmModal')).toHaveClass(/open/);
    await expect(page.locator('#confirmDetails')).toContainText(fileName);
    await page.locator('#confirmOkBtn').click();

    const uploadedRow = page.locator('#fileTbody tr', { hasText: fileName });
    await expect(uploadedRow).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#headerTransfer')).toBeVisible();
    await expect(page.locator('#htLabel')).toContainText('1/1 (100%)');
    await expect(page.locator('#drawer')).not.toHaveClass(/hidden/);
    await expect(page.locator('#jobsList .job-card').first()).toContainText('Upload');
    await expect(page.locator('#jobsList .job-card').first()).toContainText('Done');

    // Clean up uploaded test file via UI delete + confirmation
    await uploadedRow.locator('button[aria-label="Delete"]').click();
    await expect(page.locator('#confirmModal')).toHaveClass(/open/);
    await page.locator('#confirmOkBtn').click();
    await expect(uploadedRow).toHaveCount(0, { timeout: 10_000 });
  });

  test('opens ADB Connection Setup Wizard, verifies USB checklist and Wireless tab cleanly', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
    });

    await page.goto('/');
    await expect(page.locator('#setupBtn.conn-ok')).toBeVisible({ timeout: 10_000 });

    await page.locator('#setupBtn').click();
    await expect(page.locator('#setupModal')).toHaveClass(/open/);
    await expect(page.locator('#setupStatusBanner')).toHaveClass(/ok/);
    await expect(page.locator('#stepAdb')).toHaveClass(/done/);
    await expect(page.locator('#stepDevOpts')).toHaveClass(/done/);
    await expect(page.locator('#stepCable')).toHaveClass(/done/);
    await expect(page.locator('#stepAuth')).toHaveClass(/done/);
    await expect(page.locator('#setupDoneBtn')).toHaveText('Start browsing');

    await page.locator('#setupTabWifiBtn').click();
    await expect(page.locator('#setupPaneWifi')).toHaveClass(/active/);
    await expect(page.locator('#wifiPairAddr')).toBeVisible();
    await expect(page.locator('#wifiConnAddr')).toBeVisible();
    await expect(page.locator('#enableWifiBtn')).toBeVisible();

    await page.locator('#setupCloseBtn').click();
    await expect(page.locator('#setupModal')).not.toHaveClass(/open/);
    expect(errors).toEqual([]);
  });

  test('filter expands on focus, recent folders update, gallery shows non-image files, and Logs tab renders', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#setupBtn.conn-ok')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('#fileTbody tr').first()).toBeVisible({ timeout: 10_000 });

    // Compact filter expands on focus
    const compactW = (await page.locator('#searchWrap').boundingBox()).width;
    expect(compactW).toBeLessThanOrEqual(140);
    await page.locator('#filterInput').focus();
    await expect.poll(async () => (await page.locator('#searchWrap').boundingBox()).width).toBeGreaterThanOrEqual(200);
    await page.locator('#filterInput').blur();

    // Create a temp folder with a non-image .txt file and verify Recent + Gallery icon tile
    const tmpDir = '_pw_gallery_non_img';
    const tmpFile = 'readme_test.txt';
    await page.locator('#newFolderBtn').click();
    await page.locator('#mkdirNameInput').fill(tmpDir);
    await page.locator('#mkdirSubmitBtn').click();

    const dirRow = page.locator('#fileTbody tr', { hasText: tmpDir });
    await expect(dirRow).toBeVisible({ timeout: 10_000 });
    await dirRow.locator('.entry-link').click();
    await expect(page.locator('#breadcrumbs')).toContainText(tmpDir);

    // Recent folders should now list tmpDir
    await expect(page.locator('#recentFolders')).toContainText(tmpDir);

    // Upload a non-image file
    await page.locator('#uploadFilesInput').setInputFiles({
      name: tmpFile,
      mimeType: 'text/plain',
      buffer: Buffer.from('non-image gallery tile test'),
    });
    await expect(page.locator('#confirmModal')).toHaveClass(/open/);
    await page.locator('#confirmOkBtn').click();
    await expect(page.locator('#fileTbody tr', { hasText: tmpFile })).toBeVisible({ timeout: 15_000 });

    // Switch to Gallery view: must show icon tile card, NOT an empty folder state
    await page.locator('#viewGalleryBtn').click();
    await expect(page.locator('.g-card .g-file-tile')).toHaveCount(1);
    await expect(page.locator('.g-ext-badge')).toHaveText('TXT');
    await expect(page.locator('#galleryView')).toContainText(tmpFile);
    await page.locator('#viewListBtn').click();

    // Logs tab renders cleanly
    await page.locator('#tabLogsBtn').click();
    await expect(page.locator('#logsView')).toBeVisible();
    await expect(page.locator('#logsList .log-row').first()).toBeVisible({ timeout: 10_000 });
    await page.locator('#tabFilesBtn').click();

    // Clean up temp folder
    await page.locator('#upBtn').click();
    const cleanupRow = page.locator('#fileTbody tr', { hasText: tmpDir });
    await expect(cleanupRow).toBeVisible({ timeout: 10_000 });
    await cleanupRow.locator('button[aria-label="Delete"]').click();
    await expect(page.locator('#confirmModal')).toHaveClass(/open/);
    await page.locator('#confirmOkBtn').click();
    await expect(cleanupRow).toHaveCount(0, { timeout: 10_000 });
  });

  test('header transfer pill displays live progress, speed, elapsed time, and ETA and toggles drawer', async ({ page }) => {
    const now = Date.now();
    await page.route('**/api/jobs', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          jobs: [
            {
              id: 'mock-1',
              kind: 'pull',
              status: 'running',
              destDir: 'C:\\temp\\downloads',
              paths: ['/sdcard/DCIM/Camera/video.mp4'],
              total: 10,
              completed: 3,
              current: '/sdcard/DCIM/Camera/video.mp4',
              lastLine: '[42%] /sdcard/DCIM/Camera/video.mp4',
              startedAt: new Date(now - 38_000).toISOString(),
              startedAtMs: now - 38_000,
              finishedAt: null,
              finishedAtMs: null,
              elapsedMs: 38_000,
              transferredBytes: 1_300_000_000,
              totalBytes: 3_100_000_000,
              avgSpeedBps: Math.round(34.2 * 1024 * 1024),
              pct: 42,
              etaSeconds: 52,
            },
          ],
        }),
      })
    );

    await page.goto('/');
    await expect(page.locator('#headerTransfer')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('#htLabel')).toHaveText('Pull 3/10 (42%)');
    await expect(page.locator('#htSpeed')).toHaveText('34 MB/s');
    await expect(page.locator('#htElapsed')).toHaveText('00:38');
    await expect(page.locator('#htEta')).toHaveText('ETA 00:52');

    // Clicking the header transfer pill toggles the transfer queue drawer
    await expect(page.locator('#drawer')).not.toHaveClass(/hidden/);
    await page.locator('#headerTransfer').click();
    await expect(page.locator('#drawer')).toHaveClass(/hidden/);
    await page.locator('#headerTransfer').click();
    await expect(page.locator('#drawer')).not.toHaveClass(/hidden/);
  });
});
