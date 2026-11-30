# PDF Slides

Present PDF slides full-bleed in Chrome, without the built-in PDF viewer's toolbar, and
share them cleanly in Google Meet.

**App:** https://lbruand-db.github.io/pdfslides-chrome/

- Shows one page at a time on black, with no toolbar, scrollbars or cursor.
- Installable as a Chrome app: it gets its own window and works offline after the first
  visit.
- Once installed, it shows up in *Open With* for PDFs.
- Optional presenter mode (`P`): a separate audience window to share, plus a console
  with the next slide, a timer and thumbnails.
- Your PDFs are read in your browser only. Nothing is uploaded, and the app makes no
  third-party requests.

See [`SPECS/SPEC.md`](SPECS/SPEC.md) for the full specification.

## Use it

1. Open the app URL in Chrome. Optionally click **Install app**, or use the install
   icon in the address bar.
2. Drop a PDF onto the window, or click to pick one. Installed: right-click a PDF in
   Finder → *Open With → PDF Slides*.
3. Present:
   - **Simple:** share the PDF Slides tab or window in Meet. Press `F` for fullscreen.
   - **Presenter mode:** press `P`. In Meet, choose **Present now → A tab** (or
     **A window**) and pick `▶ … (Audience)`. Keep the console on your own screen.
     If you share a window and the title bar shows, press `F` in the audience window.

### Keys

| Action | Keys |
|---|---|
| Next / previous | `→` `Space` `PageDown` `Enter` / `←` `Shift+Space` `PageUp` (clickers work) |
| First / last | `Home` / `End` |
| Go to slide | digits, then `Enter` |
| Black / white screen | `B` `.` / `W` `,` |
| Fullscreen | `F` |
| Presenter mode | `P` |
| Slide overview | `G` |
| Laser pointer | `Z` |
| Timer pause / reset | `T` / `R` |
| Open a PDF | `Ctrl/⌘ O`, or drop a file |
| Help | `?` |

## Develop

There's no build step. The app is the static files in `app/`.

```sh
python3 -m http.server 8765        # from the repo root
open http://127.0.0.1:8765/app/
# Load a test deck straight from the URL:
open "http://127.0.0.1:8765/app/?url=http://127.0.0.1:8765/tests/fixtures/deck-16x9.pdf"
```

- In development (`__BUILD_ID__` not replaced), the service worker is network-first,
  so edits show up on reload.
- `scripts/make_fixtures.py` regenerates the test PDFs in `tests/fixtures/` (no
  dependencies).
- `scripts/make_icons.py` regenerates the icons (needs Pillow).
- PDF.js is vendored in `app/vendor/pdfjs/` (`pdfjs-dist` 6.5.438). To upgrade,
  replace those files and update the version in `app/vendor/pdfjs/VERSION`,
  `app/js/main.js` and the precache list in `app/sw.js`.

### Layout

```
app/                    # published as the Pages site root
  index.html            # landing, single-window mode, presenter console
  audience.html         # audience-only view
  manifest.webmanifest  # PWA manifest (file handler for .pdf)
  sw.js                 # offline cache
  js/                   # deck.js (PDF.js), renderer.js, controls.js, sync.js, storage.js, main.js, audience.js
  css/app.css
  icons/
  vendor/pdfjs/
.github/workflows/pages.yml
```

## Deploy

Every push to `main` runs `.github/workflows/pages.yml`. The workflow replaces
`__BUILD_ID__` with the short commit SHA, which busts the cache and sets the version
label, then publishes `app/` to GitHub Pages.

An open app shows **Update available → Reload** in the presenter console; the
audience window never shows it. It never reloads by itself.

One-time setup: in the repo, go to **Settings → Pages → Build and deployment →
Source: GitHub Actions**.

## License

PDF.js is Apache-2.0 (`app/vendor/pdfjs/LICENSE`).
