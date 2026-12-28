# ADB Explorer

A lightweight, modular local web UI for browsing, previewing, organizing, and transferring files from an Android device over ADB.

## Features

- **File browser** with breadcrumbs, dynamic root bookmarks, live search filter, sorting by column header (`Name`, `Items`, `Size`, `Modified`), resizable columns, and right-anchored actions
- **Empty folders & item counts** — dedicated `Items` column with muted styling for empty folders
- **Gallery view** with fast disk/SQLite-cached WebP thumbnails powered by a persistent Python Pillow worker pool (with JPEG EXIF thumbnail fast-path)
- **Large files tab** — dedicated tab to scan storage for large files (default `>= 2 GB`, customizable in `MB`/`GB` with quick presets) to clean up space
- **Sizes menu** — calculate current folder size, all subfolder sizes in one ADB call, or enable `Auto sizes` mode while browsing (persisted in SQLite via `node:sqlite`)
- **File operations** — upload files or entire folders from PC (`adb push`, via `Upload` menu or OS drag-and-drop), create folders, move via folder picker or drag-and-drop, pull files/folders (`adb pull -a`), and delete with confirmation dialogs
- **Responsive UI** — collapsible icon-only desktop sidebar, off-canvas mobile drawer, Lucide inline SVG icons (zero emojis), custom dark checkboxes and scrollbars
- **Transfer queue** — unified background `adb push` / `adb pull` job drawer with progress and quick "Open folder" action
- **Hardened local security** — bound to `127.0.0.1`, per-session CSRF token + JSON-only POST enforcement, `Host` / `Origin` / `Sec-Fetch-Site` validation against DNS rebinding and drive-by browser requests, sandboxed CSP on remote file previews (SVG/XML XSS protection), remote/local path traversal guards, and Pillow image-bomb / preview byte caps

## Project Structure

```text
server.mjs              # HTTP entrypoint & static asset router
thumb_worker.py         # Persistent Python Pillow WebP thumbnail worker
src/
  config.mjs            # Paths, limits, and ADB binary discovery
  security.mjs          # CSRF, Host/Origin checks, CSP headers, path validators
  db.mjs                # SQLite (WAL) prepared statements & in-memory caches
  adb.mjs               # ADB execution, ls/df parsers, sandboxed file streaming
  thumbs.mjs            # Persistent Python worker pool manager
  jobs.mjs              # Background adb pull job queue
  routes.mjs            # /api/* HTTP route handlers
public/
  index.html            # Clean HTML layout shell (~230 lines)
  css/styles.css        # Application stylesheet
  js/
    app.js              # Bootstrap, tabs, and global shortcuts
    api.js              # CSRF-authenticated fetch helpers & formatters
    state.js            # Shared UI state & storage keys
    icons.js            # Inline Lucide SVG definitions & file-type icons
    ui.js               # Toasts, confirmation modal, sidebar, column resizers
    modals.js           # Preview lightbox, New Folder, Move, drag-and-drop
    upload.js           # PC-to-device file/folder upload & OS drag-and-drop
    files-view.js       # Table/Gallery rendering, bookmarks, sizes, sorting
    large-files.js      # Large files scanner tab
    jobs-drawer.js      # ADB pull transfer queue drawer
tests/
  app.test.mjs          # Node API & security integration tests
  e2e.spec.mjs          # Playwright Chrome end-to-end browser tests
```

## Prerequisites

- Node.js 24+ (uses built-in `node:sqlite` and `node:test`)
- Android Platform Tools (`adb.exe`) with USB Debugging authorized on the device
- Python 3 with Pillow (`pip install pillow`) for fast WebP thumbnail generation

## Run

```bash
npm start
```

Or on Windows, double-click `start-ui.bat`. Then open `http://127.0.0.1:4321`.

## Tests

API & security integration tests:

```bash
node --test tests/app.test.mjs
```

Playwright end-to-end tests:

```bash
npm run test:e2e
```
