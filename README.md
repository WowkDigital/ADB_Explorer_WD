# ADB Explorer

A lightweight, modular local web UI for browsing, previewing, organizing, and transferring files from an Android device over ADB — ready to run right after `git clone`.

## Quick Start (After `git clone`)

**Windows:**
Double-click `start-ui.bat` (bundles official Android Platform-Tools `adb.exe` directly in `vendor/platform-tools-win32/`, installs `sharp` on first launch, and opens the browser automatically).

**macOS / Linux:**
```bash
chmod +x start-ui.sh
./start-ui.sh
```
On first launch, `scripts/setup.mjs` automatically downloads official Google Android Platform-Tools for your OS and installs `sharp`. **No Python or Android Studio required.**

**Manual start:**
```bash
npm install
npm run setup
npm run start:open
```

When you open `http://127.0.0.1:4321`, if no Android device is connected yet, the **ADB Connection Setup Wizard** opens automatically to walk you through USB Debugging or Wireless (Wi-Fi) Debugging.

## Features

- **Out-of-the-box setup** — bundled Windows ADB (`vendor/platform-tools-win32/`), automatic Platform-Tools downloader on macOS/Linux (and 1-click button inside the UI), cross-platform launchers, zero Python dependency
- **ADB Connection Setup Wizard** — live 4-step USB checklist with Samsung/Xiaomi/Pixel tips, unauthorized prompt helper (`Re-trigger prompt` / `Restart ADB server`), Android 11+ Wireless Debugging pairing & connect, 1-click USB-to-Wi-Fi (`port 5555`) switch, and multi-device selector
- **File browser** with breadcrumbs, core system `Bookmarks` + separate `Recent` folders, compact auto-expanding filter, sorting by column header (`Name`, `Items`, `Size`, `Modified`), resizable columns, right-anchored actions, and inline local destination selector
- **Empty folders & item counts** — dedicated `Items` column with muted styling for empty folders
- **Gallery view** — native Node.js `sharp` + pure-JS JPEG EXIF fast-path WebP thumbnails for images, plus clean icon tile cards with extension badges for non-image files
- **Large files tab** — dedicated tab to scan storage for large files (default `>= 2 GB`, customizable in `MB`/`GB` with quick presets) to clean up space
- **Logs tab** — live in-app server/ADB/transfer log viewer with level filtering and clear action
- **Compact header** — SVG storage pie chart with short `used / total` label and `Connect` button with live status indicator dot
- **Sizes menu** — calculate current folder size, all subfolder sizes in one ADB call, or enable `Auto sizes` mode while browsing (persisted in SQLite via `node:sqlite`)
- **File operations** — upload files or entire folders from PC (`adb push`, via `Upload` menu or OS drag-and-drop), create folders, move via folder picker or drag-and-drop, pull files/folders (`adb pull -a`), and delete with confirmation dialogs
- **Responsive UI** — collapsible icon-only desktop sidebar, off-canvas mobile drawer, Lucide inline SVG icons (zero emojis), custom dark checkboxes and scrollbars
- **Transfer queue** — unified background `adb push` / `adb pull` job drawer plus a live top-header progress pill (items `X/Y`, `%`, average speed, elapsed time, and ETA) with quick "Open folder" action
- **Hardened local security** — bound to `127.0.0.1`, per-session CSRF token + JSON-only POST enforcement, `Host` / `Origin` / `Sec-Fetch-Site` validation against DNS rebinding and drive-by browser requests, sandboxed CSP on remote file previews (SVG/XML XSS protection), remote/local path traversal guards, strict IPv4:port / pairing code validation, and `sharp` pixel/byte caps

## Project Structure

```text
server.mjs              # HTTP entrypoint, static asset router, and --open launcher
start-ui.bat            # One-click Windows launcher
start-ui.sh             # One-click macOS / Linux launcher
scripts/
  setup.mjs             # First-run Node/ADB/sharp readiness check & auto-installer
vendor/
  platform-tools-win32/ # Bundled Google ADB binaries for instant Windows startup
src/
  config.mjs            # Paths, limits, and dynamic ADB binary discovery
  adb-installer.mjs     # ADB version check & automatic Platform-Tools downloader
  security.mjs          # CSRF, Host/Origin checks, CSP headers, path & wireless validators
  db.mjs                # SQLite (WAL) prepared statements & in-memory caches
  adb.mjs               # ADB execution, multi-device selection, ls/df parsers, streaming
  thumbs.mjs            # Native Node sharp + pure-JS EXIF fast-path WebP thumbnails
  jobs.mjs              # Background adb pull / adb push job queue
  logger.mjs            # In-memory ring-buffer logger for the Logs tab
  routes.mjs            # /api/* HTTP route handlers (including /api/adb/* wizard APIs)
public/
  index.html            # Clean HTML layout shell & Connection Setup Wizard modal
  css/styles.css        # Application & wizard stylesheet
  js/
    app.js              # Bootstrap, tabs, and global shortcuts
    api.js              # CSRF-authenticated fetch helpers & formatters
    state.js            # Shared UI state & storage keys
    icons.js            # Inline Lucide SVG definitions & file-type icons
    ui.js               # Toasts, confirmation modal, sidebar, column resizers
    setup-wizard.js     # Interactive USB & Wireless ADB Connection Setup Wizard
    modals.js           # Preview lightbox, New Folder, Move, drag-and-drop
    upload.js           # PC-to-device file/folder upload & OS drag-and-drop
    files-view.js       # Table/Gallery rendering, bookmarks, sizes, sorting
    large-files.js      # Large files scanner tab
    logs-view.js        # Live server/ADB Logs tab viewer
    jobs-drawer.js      # ADB pull / push transfer queue drawer
tests/
  app.test.mjs          # Node API & security integration tests
  e2e.spec.mjs          # Playwright Chrome end-to-end browser tests
```

## Prerequisites

- Node.js **22.5+** (recommended: Node.js 24 LTS; uses built-in `node:sqlite` and `node:test`)
- An Android phone with USB Debugging or Wireless Debugging enabled

## Tests

API & security integration tests:

```bash
node --test tests/app.test.mjs
```

Playwright end-to-end tests:

```bash
npm run test:e2e
```
