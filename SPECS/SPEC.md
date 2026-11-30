# PDF Slides: Specification

## 1. Summary

**PDF Slides** is an installable Chrome app (a Progressive Web App, or PWA) hosted
on **GitHub Pages**. It shows a PDF as a full-bleed slide deck with **no toolbar, no
scrollbars and no visible chrome**, and you can share it cleanly in Google Meet.

Once installed, it:

- Opens in its own app window with no address bar or tabs.
- Works **offline**.
- Registers as a **PDF handler**, so you can right-click → *Open With → PDF Slides*
  in Finder or Explorer.

It replaces Chrome's built-in PDF viewer, which has a toolbar you can't remove and
was not built for presenting.

> Note: legacy "Chrome Apps" (packaged apps) have been discontinued by Google.
> Installed PWAs are their modern replacement and are what this spec targets.

## 2. Goals

| # | Goal |
|---|------|
| G1 | Static site on GitHub Pages. No backend, no server to run. |
| G2 | Installable PWA: standalone window, offline after first load, its own icon in the Dock or Start menu. |
| G3 | Opens PDFs through the OS (File Handling API), drag-and-drop, or the file picker. |
| G4 | Shows one PDF page at a time, scaled to fit, centered, on a black background, with no UI on the shared surface. |
| G5 | Keyboard and presentation-clicker navigation. |
| G6 | Presenter view (current and next slide, counter, timer), plus a separate audience window to share in Meet. |
| G7 | Fast, sharp rendering: HiDPI-aware, adjacent slides pre-rendered so slide changes feel instant. |
| G8 | Privacy: PDFs are read in the browser only and never uploaded. No analytics, no third-party requests. |

## 3. Non-goals

- Editing, annotating or saving PDFs.
- Text selection, search, forms, printing.
- Speaker notes from external files in v1 (see §14).
- A single-file or `file://` build.
- Browsers other than desktop Chrome/Chromium. Edge should work; Firefox and Safari
  lack File Handling and PWA install, so they get the in-browser experience at best.
- A Chrome extension or Chrome Web Store listing.
- Mobile or touch-first use.

## 4. Platform and technology

- **Hosting**: GitHub Pages for the public repo `lbruand-db/pdfslides-chrome`, served
  at **`https://lbruand-db.github.io/pdfslides-chrome/`**. The app must work under the
  `/pdfslides-chrome/` sub-path, so all URLs are relative (`./`). The code is public;
  user PDFs never are.
- **PDF rendering**: **PDF.js** (`pdfjs-dist`, Apache-2.0), pinned and **vendored**
  in the repo. No CDN, so the app works offline and makes no third-party requests.
  Only the core library and the worker are used, not the PDF.js viewer UI.
- **Code**: vanilla JS as ES modules, plain CSS. No framework, no bundler, no npm
  install needed to run. `npm`/`npx` is allowed for dev tooling only (tests, linting).
- **Security policy**: GitHub Pages can't set HTTP headers, so the policy is set via
  `<meta http-equiv="Content-Security-Policy">`:
  `default-src 'self'; img-src 'self' blob: data:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data: https:`
  (`connect-src https:` is only needed for the optional `?url=` loading, see §6.1).

### Repository layout

```
SPECS/SPEC.md
app/                         # published as the Pages site root
  index.html                 # landing screen + presenter console + single-window view
  audience.html              # audience-only view (slide only)
  manifest.webmanifest
  sw.js                      # service worker (offline cache)
  js/
    main.js                  # app bootstrap, routing between landing/console
    deck.js                  # PDF loading (PDF.js wrapper), page cache, render queue
    renderer.js              # canvas sizing, DPR, bitmap cache, draw
    controls.js              # keyboard/clicker/mouse handling
    sync.js                  # presenter <-> audience messaging
    storage.js               # prefs, resume position, recent decks (OPFS)
    audience.js
  css/app.css
  icons/                     # 192, 512, maskable, monochrome, plus favicon
  vendor/pdfjs/              # pdf.min.mjs, pdf.worker.min.mjs, LICENSE, VERSION
.github/workflows/pages.yml  # deploy app/ to GitHub Pages on push to main
tests/                       # Playwright smoke tests (optional, CI)
README.md
```

### Deployment

- A GitHub Actions workflow (`actions/upload-pages-artifact` +
  `actions/deploy-pages`) publishes `app/` on every push to `main`.
- Before upload, the workflow replaces the `__BUILD_ID__` placeholder in `sw.js` and
  `index.html` with the short commit SHA. This busts the cache and shows the version
  in the help overlay.
- For local development, any static server works (e.g. `python3 -m http.server -d app`).
  `localhost` counts as a secure context, so the service worker and install both
  work there.

## 5. PWA details

### 5.1 Manifest (`manifest.webmanifest`)

```json
{
  "name": "PDF Slides",
  "short_name": "Slides",
  "id": "./",
  "start_url": "./",
  "scope": "./",
  "display": "standalone",
  "background_color": "#000000",
  "theme_color": "#000000",
  "icons": [ "...192, 512, maskable..." ],
  "file_handlers": [{
    "action": "./",
    "accept": { "application/pdf": [".pdf"] },
    "launch_type": "single-client"
  }],
  "launch_handler": { "client_mode": "focus-existing" }
}
```

- **File handling**: `index.html` registers `window.launchQueue.setConsumer(...)`.
  When it receives a `launchParams.files[0]` (a `FileSystemFileHandle`), it loads
  that deck. With `focus-existing`, opening another PDF from Finder replaces the
  deck in the existing window instead of spawning a new one.
- **Title bar**: the standard app title bar is kept (no Window Controls Overlay) unless
  the Meet prototype (§15) shows a clear benefit.

### 5.2 Service worker (`sw.js`)

- On install, precache all app-shell files (HTML, JS, CSS, icons, PDF.js and its
  worker, standard fonts, wasm decoders, ICC profile) under the cache name
  `pdfslides-<BUILD_ID>`. CMaps (CJK fonts, 1.6 MB) are cached the first time a PDF
  needs them.
- In development (`BUILD_ID` placeholder not replaced), use network-first so edits
  show up on reload.
- Fetch strategy: cache-first for same-origin app-shell requests, falling back to the
  network for anything else. Cross-origin requests (only `?url=` PDFs) are never
  cached.
- Update flow: the new service worker installs and waits. The **presenter console**
  (never the audience window) shows a small "Update available — reload" toast.
  Nothing reloads by itself, because that would be disastrous mid-presentation.
- On activate, delete old `pdfslides-*` caches.

### 5.3 Install UX

- The landing screen shows an **Install app** button when `beforeinstallprompt` has
  fired. It's hidden when the app is already running standalone
  (`matchMedia('(display-mode: standalone)')`).
- The app still works fully as a normal browser tab without installing. In that case
  File Handling is the only thing missing.

## 6. User experience

### 6.1 Opening a deck

Ways to open a PDF, in order of convenience:

1. **From the OS**: double-click (if PDF Slides is set as the default app), or
   *Open With → PDF Slides*.
2. **Drag-and-drop** a PDF anywhere in the window, at any time. It replaces the
   current deck.
3. **Open…** button or `Ctrl/Cmd+O`: uses `showOpenFilePicker()`, falling back to
   `<input type=file>`.
4. **Recent decks** on the landing screen (see §10).
5. **URL** (optional): `?url=https://…/deck.pdf` fetches the PDF, if the host allows
   cross-origin requests (e.g. `raw.githubusercontent.com`). If it fails, show a clear
   error suggesting download and open.

The landing screen has a large drop zone, the Open button, the recent decks list,
the Install button and a short shortcut cheat sheet.

### 6.2 Two modes

**A. Single-window mode (the default; every deck opens in this mode)**
**One PDF page at a time**: never continuous scroll, never two-up. Each navigation
replaces the page shown. The window shows the current slide only, letterboxed on
black, with all UI hidden.
A small `n / N` overlay appears briefly on navigation, then fades. Press `F` for
fullscreen. You share **this tab or window** in Meet.

**B. Presenter mode (opt-in, press `P`)**
Never entered automatically or suggested by a prompt. It's only listed in the help
overlay and the landing cheat sheet. Both windows also show one page at a time.
- The current window becomes the **presenter console**.
- The **audience window** opens via `window.open("./audience.html", "pdfslides-audience", "popup,width=1280,height=720")`,
  sized to the deck's aspect ratio. In the installed app it opens as a separate app
  window. It shows only the slide: black background, no overlay, cursor hidden once
  idle. Its `document.title` is `"▶ <pdf name> (Audience)"` so it's easy to spot in
  Meet's share picker.
- If the audience window is closed, the console shows "Audience window closed — press
  P to reopen".
- If the audience window is reloaded, it reconnects on its own and re-syncs (see §7).

### 6.3 Presenter console layout

```
┌─────────────────────────────────────────────┬───────────────────────┐
│                                             │  NEXT                 │
│                                             │  ┌─────────────────┐  │
│              CURRENT SLIDE                  │  │   next slide    │  │
│              (large)                        │  └─────────────────┘  │
│                                             │                       │
│                                             │  Slide 7 / 32         │
│                                             │  ⏱ 00:12:45  ⟲        │
│                                             │  🕐 14:32   ● Audience │
├─────────────────────────────────────────────┴───────────────────────┤
│  [thumbnail strip, scrollable, current highlighted, click to jump]  │
└─────────────────────────────────────────────────────────────────────┘
```

- Elapsed timer: starts on the first navigation after entering presenter mode. `T`
  pauses, `R` resets.
- Wall clock.
- Audience connection indicator (● connected / ○ closed).
- Thumbnail strip: lazily rendered at low resolution.

### 6.4 Keyboard and clicker controls

Shortcuts work in both the console and the audience window. In the audience window,
key presses are forwarded to the presenter, which owns the state.

Clickers are supported only through the standard keys below (PageUp/PageDown, arrows,
`.`/`B`). No vendor-specific key mappings (e.g. `F5`, `Esc`, `Tab`).

| Action | Keys |
|---|---|
| Next slide | `→` `↓` `Space` `PageDown` `Enter` `N` `L`, mouse click (single-window / audience) |
| Previous slide | `←` `↑` `Shift+Space` `PageUp` `Backspace` `H` |
| First / last | `Home` / `End` |
| Go to slide | type digits then `Enter` (e.g. `1` `2` `Enter`) |
| Black screen toggle | `B` or `.` (common clicker "blank" key) |
| White screen toggle | `W` or `,` |
| Fullscreen toggle | `F` (applies to the window that has focus) |
| Presenter mode toggle | `P` |
| Slide overview grid | `G` or `O` (`Esc` or `Enter` to leave) |
| Laser pointer toggle | `Z`: hides the cursor, shows a red dot following the mouse; the dot is mirrored to the audience window (position sent as normalized slide coordinates) |
| Timer pause / reset | `T` / `R` |
| Help overlay | `?` (console / single-window only) |
| Open another PDF | `Ctrl/Cmd+O` |

Mouse wheel navigates slides, debounced to one slide per gesture. The cursor
auto-hides after 2 s of inactivity on any surface that shows only the slide.

## 7. Presenter ↔ audience sync

The two windows share the same origin, so the standard APIs work:

- **Channel**: `BroadcastChannel("pdfslides")` for state messages. The audience also
  keeps the `window.opener` reference when available.
- **Deck transfer**: the audience runs its **own PDF.js instance**, so it renders at
  its own size and pixel density. When it connects, it sends `hello`. The presenter
  replies with `deck` (`{ name, bytes: ArrayBuffer, deckKey }`) followed by `state`.
  (Later optimization: if the deck is in OPFS (§10), send only its key and let the
  audience read the bytes from OPFS.)
- **Messages**:
  - presenter → audience: `deck`, `state { page, blank: null|'black'|'white', pointer: {x,y}|null }`
  - audience → presenter: `hello`, `key { code, shiftKey }`, `click`, `bye`
- The presenter owns all state; the audience only displays it. Messages carry a
  monotonically increasing `seq` so stale messages are ignored.
- The presenter detects a closed audience from `bye` on `pagehide`, or by polling
  `audienceWindow.closed` once a second.

## 8. Sharing with Google Meet

Recommended flow, to be documented in the README:

1. Open PDF Slides, load the deck, press `P`.
2. In Meet: **Present now**, then pick the audience surface:
   - **Browser (not installed)**: choose **A tab** → `▶ … (Audience)`. Tab capture
     includes only page content, so no address bar or title bar.
   - **Installed app**: the audience is an app window. Pick it under **A window**, or
     under **A tab** if Chrome lists it there (to verify, see §15). To avoid the
     app's title bar in a window share, press `F` in the audience window
     (fullscreen) or put it on a second monitor.
3. Present with the console window on your main screen.

The audience surface must:

- Render on solid black (`#000`) with the slide letterboxed. No borders, shadows or
  rounded corners.
- Never show scrollbars (`overflow: hidden` on `html, body`).
- Never show overlays, toasts, tooltips, focus rings or the cursor (once idle).
- Re-render at the new size on `resize` or a pixel density change, staying sharp.

## 9. Rendering

- Each slide is rendered by PDF.js into a `<canvas>` sized to
  `cssSize × devicePixelRatio`, fit-to-contain within the viewport. The PDF page's
  `/Rotate` and crop box are respected.
- **Cache**: keep `ImageBitmap`s for the current slide ±2 at the current target size
  in a small LRU of about 8 entries per window. Pre-render neighbors at idle priority
  after each navigation, so navigating shows the result from cache instantly.
- Slide changes swap a pre-rendered bitmap onto the visible canvas with
  `drawImage`, so there's no flash of an empty canvas. Use an optional CSS fade of at
  most 120 ms, off by default.
- The cache is keyed by `(page, width, height, dpr)`. Each window computes its own
  key.
- Cancel in-flight render tasks when the user navigates quickly
  (`renderTask.cancel()`).
- Render the annotation layer only for **links**: internal links jump to the target
  slide, external links open in a browser tab, and only from the console or
  single-window mode. They are never clickable in the audience window.
- Very large PDFs (100+ pages, heavy images) must stay responsive. Load pages lazily
  and render thumbnails at low resolution on idle.

## 10. State and persistence

All storage is local to the browser profile, and nothing is sent anywhere.

- `localStorage` (`pdfslides:` prefix): preferences (fade, auto-hide delay, audience
  window size, "remember recent decks" on/off) and the last slide per deck, keyed by
  `name + size + lastModified`. On reopening a known deck, show "Resume at slide 14?"
  for 5 s (Enter = yes; any navigation = no).
- **Recent decks** (on by default, can be turned off):
  - When the deck came from a `FileSystemFileHandle` (file picker or OS launch),
    store the handle in IndexedDB. Reopening it may need one permission click.
  - Otherwise (drag-and-drop or `<input>`), store a copy of the bytes in the
    **Origin Private File System** (OPFS). Keep at most 10 decks or 500 MB, evicting
    the oldest first.
  - The landing screen lists recent decks (name, page count, first-slide thumbnail,
    last opened), each with a remove (×) button, plus "Clear all".

## 11. Error handling

- Non-PDF or corrupt file: friendly message; the previous deck stays loaded if there
  was one.
- Password-protected PDF: prompt for the password via PDF.js's `onPassword`.
- Popup blocked when pressing `P`: show "Allow pop-ups for this site", with
  instructions. `window.open` is called directly inside the key handler, which counts
  as a user gesture.
- Storage quota exceeded: skip saving the deck to OPFS and show a one-time notice.
- `?url=` fetch fails (cross-origin block or 404): explain and offer the file picker.
- Offline with no cached app shell (first visit while offline): the browser's own
  error page. Nothing can be done about that.

## 12. Testing

- **Playwright** smoke tests in CI on Chromium, run against a local static server:
  - load fixture PDFs (16:9, 4:3, rotated pages, a password-protected one, a
    150-page one);
  - check keyboard navigation and the page counter;
  - press `P` and check the audience window syncs page changes;
  - check that the service worker installs and the app reloads offline
    (`context.setOffline(true)`).
- Manual checklist (README): install, Open With, clicker, Meet share.

## 13. Acceptance criteria

1. Visiting the Pages URL in Chrome shows the landing screen. DevTools → Network shows
   **no third-party requests**, and DevTools → Application shows a valid manifest and
   an active service worker.
2. Chrome offers to install the app. Once installed, it opens in a standalone
   window.
3. With Wi-Fi off, the installed app launches and opens a local PDF normally.
4. In Finder, *Open With → PDF Slides* on a `.pdf` launches the app, or focuses the
   open app, and shows slide 1 of that PDF.
5. A 16:9 PDF shows full-bleed on black, with no visible UI after 2 s.
6. `→`, `PageDown` and `Space` advance; `←` and `PageUp` go back. A USB clicker
   sending PageUp/PageDown/`.` works for all three buttons.
7. Slide changes to already-visited or adjacent slides show no blank frame, with
   under 50 ms perceived latency on a typical laptop.
8. `P` opens the audience window. Navigating from either window updates both within
   one frame. The console shows the next slide, the counter, the timer and the
   audience indicator.
9. Reloading the audience window re-syncs to the current slide without touching the
   console.
10. In a Meet call, remote participants see only the slide: no toolbar, scrollbar,
    overlay, title bar or cursor (once idle).
11. Resizing or fullscreening the audience window re-renders sharply within 200 ms.
    Text is sharp on a Retina display (DPR 2).
12. A 150-page PDF opens in under 2 s to the first slide, and navigation stays smooth.
13. Pushing to `main` deploys a new version. An open console shows "Update
    available"; the audience window never shows it.

## 14. Possible future work

- Speaker notes: read from PDF annotations (e.g. sticky notes on each page), from a
  sidecar Markdown file, or from Beamer split note pages (`show notes on second
  screen`).
- Drawing / ink overlay mirrored to the audience.
- Zoom into a region of the slide.
- Remote control from a phone (would need a signaling channel; out of scope for a
  static site without a backend).

## 15. Decisions and open items

### Decided

| Topic | Decision |
|---|---|
| Hosting | Public repo `lbruand-db/pdfslides-chrome` with free GitHub Pages at `https://lbruand-db.github.io/pdfslides-chrome/`. |
| Default mode | Single-window mode, one page at a time. Presenter mode is opt-in (`P`) and never suggested. |
| Clicker keys | Standard keys only (PageUp/PageDown, arrows, `.`/`B`). No vendor-specific mappings. |
| Delivery | Installable PWA only. No single-file or `file://` build. |

### To verify early (prototype first)

1. **Meet share picker and PWA windows**: does an installed-app audience window show
   up under "A tab", or only under "A window"? If only the latter, does fullscreen or
   Window Controls Overlay remove the title bar from the capture well enough? The
   answer determines the recommended sharing flow in the README. The fallback is to
   run in a normal browser tab and share "A tab".
2. Should the presenter console use Window Controls Overlay, or keep a standard
   title bar? Default: standard title bar unless the prototype shows a clear benefit.
