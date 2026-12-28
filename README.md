# ADB Explorer

A lightweight local web UI for browsing, previewing, organizing, and transferring files from an Android device over ADB.

## Features

- **File browser** with breadcrumbs, dynamic root bookmarks, live search filter, sorting by column header (`Name`, `Items`, `Size`, `Modified`), resizable columns, and right-anchored actions
- **Empty folders & item counts** — dedicated `Items` column with muted styling for empty folders
- **Gallery view** with fast disk/SQLite-cached WebP thumbnails powered by a persistent Python Pillow worker pool (with JPEG EXIF thumbnail fast-path)
- **Large files tab** — dedicated tab to scan storage for large files (default `>= 2 GB`, customizable in `MB`/`GB` with quick presets) to clean up space
- **Sizes menu** — calculate current folder size, all subfolder sizes in one ADB call, or enable `Auto sizes` mode while browsing (persisted in SQLite via `node:sqlite`)
- **File operations** — create folders, move via folder picker or drag-and-drop, pull files/folders (`adb pull -a`), and delete with confirmation dialogs
- **Responsive UI** — collapsible icon-only desktop sidebar, off-canvas mobile drawer, Lucide inline SVG icons (zero emojis), custom dark checkboxes and scrollbars
- **Transfer queue** — background `adb pull` job drawer with progress and quick "Open folder" action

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

API / integration tests:

```bash
node --test tests/app.test.mjs
```

Playwright end-to-end tests:

```bash
npm run test:e2e
```

## Notes

- Local runtime caches (`adb-explorer.db`, `.thumb-cache/`, `downloads/`) are excluded from Git via `.gitignore`.
- The server binds strictly to `127.0.0.1` for local use.
