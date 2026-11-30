// PDF Slides: landing screen, single-window mode and presenter console.
import { openDeck, PasswordCancelled } from "./deck.js";
import { RenderQueue, SlideView, PRIORITY, renderThumb } from "./renderer.js";
import { createKeyHandler, bindKeys, bindWheel, autoHideCursor, toggleFullscreen } from "./controls.js";
import { prefs, positions, recent } from "./storage.js";
import { AudienceLink } from "./sync.js";
import { BUILD_ID, IS_DEV } from "./version.js";

const $ = (id) => document.getElementById(id);

const S = {
  deck: null,
  queue: null,
  page: 1,
  blank: null, // null | "black" | "white"
  mode: "landing", // "landing" | "single" | "presenter"
  laser: false,
  pointer: null, // {x, y} normalized to the slide, or null
  resumeOffer: null, // page number offered for resume
  loading: false,
};

// ---------- views ----------

const onLink = async (link) => {
  if (link.url) {
    window.open(link.url, "_blank", "noopener,noreferrer");
    return;
  }
  const page = await S.deck?.resolveDest(link.dest);
  if (page) goTo(page);
};

const stageView = new SlideView($("stage-view"), { priority: PRIORITY.current, links: true, onLink });
const consoleView = new SlideView($("console-view"), { priority: PRIORITY.current, links: true, onLink });
const nextView = new SlideView($("next-view"), { priority: PRIORITY.next });

// ---------- loading ----------

async function loadFile(file, handle = null) {
  if (!file) return;
  if (file.type && file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
    showError(`“${file.name}” is not a PDF.`);
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  await loadBytes(bytes, { name: file.name, size: file.size, lastModified: file.lastModified }, handle);
}

async function loadBytes(bytes, meta, handle = null) {
  if (S.loading) return;
  S.loading = true;
  document.body.classList.add("loading");
  let deck;
  try {
    deck = await openDeck(bytes, meta);
  } catch (err) {
    if (!(err instanceof PasswordCancelled)) {
      console.error(err);
      showError(`Could not open “${meta.name}”: ${err?.message || err}`);
    }
    return;
  } finally {
    S.loading = false;
    document.body.classList.remove("loading");
  }

  const old = S.queue;
  S.deck = deck;
  S.queue = new RenderQueue(deck);
  for (const v of [stageView, consoleView, nextView]) v.setQueue(S.queue);
  old?.destroy();
  old?.deck.destroy();

  S.page = 1;
  S.blank = null;
  dismissResume();
  try {
    const { w, h } = await S.queue.pageSize(1);
    S.aspect = w / h;
  } catch {
    S.aspect = 16 / 9;
  }
  document.title = `${deck.name} — PDF Slides`;
  $("landing-error").hidden = true;
  buildThumbs();
  if (!$("grid").hidden) closeGrid();

  if (S.mode === "landing") setMode("single");
  render({ counter: false });
  audience.sendDeck();
  audience.sendState();

  const saved = positions.get(deck.key);
  if (saved && saved > 1 && saved <= deck.numPages) offerResume(saved);

  rememberRecent(deck, handle);
}

async function rememberRecent(deck, handle) {
  let thumb = null;
  try {
    const c = document.createElement("canvas");
    await renderThumb(S.queue, 1, c, 160, 90);
    thumb = await new Promise((r) => c.toBlob(r, "image/png"));
  } catch {
    /* no thumbnail */
  }
  const warning = await recent.remember(deck, { handle, thumb });
  if (warning) toast(warning, 4000);
  refreshRecent();
}

async function openPicker() {
  if (window.showOpenFilePicker) {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }],
        excludeAcceptAllOption: false,
        id: "pdfslides",
      });
      await loadFile(await handle.getFile(), handle);
    } catch (err) {
      if (err?.name !== "AbortError") showError(err.message);
    }
    return;
  }
  $("file-input").click();
}

$("file-input").addEventListener("change", (e) => {
  const f = e.target.files?.[0];
  e.target.value = "";
  loadFile(f);
});
$("dropzone").addEventListener("click", openPicker);

// Drag and drop, anywhere, any time.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  $("drop-overlay").hidden = false;
});
addEventListener("dragover", (e) => {
  if (hasFiles(e)) e.preventDefault();
});
addEventListener("dragleave", () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $("drop-overlay").hidden = true;
  }
});
addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("drop-overlay").hidden = true;
  const item = [...(e.dataTransfer?.items || [])].find((i) => i.kind === "file");
  if (!item) return;
  const handlePromise = item.getAsFileSystemHandle?.();
  const file = item.getAsFile();
  let handle = null;
  try {
    handle = (await handlePromise) || null;
    if (handle?.kind !== "file") handle = null;
  } catch {
    handle = null;
  }
  loadFile(file, handle);
});

// Launched from the OS ("Open with PDF Slides").
if ("launchQueue" in window) {
  window.launchQueue.setConsumer(async (params) => {
    const handle = params.files?.[0];
    if (!handle) return;
    try {
      await loadFile(await handle.getFile(), handle);
    } catch (err) {
      showError(err.message);
    }
  });
}

// Optional ?url=https://…/deck.pdf
async function loadFromUrlParam() {
  const url = new URLSearchParams(location.search).get("url");
  if (!url) return;
  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "deck.pdf");
    await loadBytes(bytes, { name, size: bytes.byteLength, lastModified: 0 });
  } catch (err) {
    showError(
      `Could not load ${url} (${err.message}). The site may not allow it. Download the PDF and open it instead.`,
    );
  }
}

// ---------- recent decks ----------

async function refreshRecent() {
  const list = await recent.list();
  $("recent").hidden = list.length === 0;
  const ul = $("recent-list");
  ul.replaceChildren(
    ...list.map((e) => {
      const li = document.createElement("li");
      const open = document.createElement("button");
      open.type = "button";
      open.className = "recent-item";
      if (e.thumb) {
        const img = document.createElement("img");
        img.alt = "";
        const url = URL.createObjectURL(e.thumb);
        img.src = url;
        img.onload = () => URL.revokeObjectURL(url);
        open.append(img);
      } else {
        const ph = document.createElement("div");
        ph.className = "thumb-ph";
        open.append(ph);
      }
      const meta = document.createElement("div");
      meta.className = "recent-meta";
      const name = document.createElement("strong");
      name.textContent = e.name;
      const sub = document.createElement("span");
      sub.textContent = `${e.pages} slides · ${new Date(e.openedAt).toLocaleString()}`;
      meta.append(name, sub);
      open.append(meta);
      open.addEventListener("click", async () => {
        try {
          const { file, handle } = await recent.load(e);
          await loadFile(file, handle);
        } catch (err) {
          showError(`${e.name}: ${err.message}`);
        }
      });
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "icon-btn recent-remove";
      rm.title = "Remove from recent decks";
      rm.textContent = "×";
      rm.addEventListener("click", async () => {
        await recent.remove(e.key);
        refreshRecent();
      });
      li.append(open, rm);
      return li;
    }),
  );
}
$("recent-clear").addEventListener("click", async () => {
  await recent.clear();
  refreshRecent();
});

// ---------- navigation & rendering ----------

function goTo(n, { fromUser = true } = {}) {
  if (!S.deck) return;
  const page = Math.max(1, Math.min(S.deck.numPages, n));
  if (fromUser) S.resumeOffer && dismissResume();
  if (S.mode === "presenter" && fromUser) timer.startIfIdle();
  if (page === S.page) return;
  S.page = page;
  positions.set(S.deck.key, page);
  render();
}

function render({ counter = true } = {}) {
  if (!S.deck) return;
  const p = S.page;
  const n = S.deck.numPages;
  document.body.dataset.blank = S.blank || "";

  if (S.mode === "single") {
    stageView.show(p).then(() => stageView.prefetch([p + 1, p - 1, p + 2, p - 2]));
    if (counter) flashCounter();
  } else if (S.mode === "presenter") {
    consoleView.show(p).then(() => consoleView.prefetch([p + 1, p - 1]));
    if (p < n) {
      $("next-end").hidden = true;
      $("next-view").hidden = false;
      nextView.show(p + 1).then(() => nextView.prefetch([p + 2]));
    } else {
      $("next-view").hidden = true;
      $("next-end").hidden = false;
    }
    $("console-counter").textContent = `${p} / ${n}`;
    const badge = $("blank-badge");
    badge.hidden = !S.blank;
    badge.textContent = S.blank === "white" ? "Audience sees: WHITE" : "Audience sees: BLACK";
    highlightThumb();
  }
  audience.sendState();
}

let counterTimer = 0;
function flashCounter() {
  const el = $("counter");
  el.textContent = `${S.page} / ${S.deck.numPages}`;
  el.classList.add("show");
  clearTimeout(counterTimer);
  counterTimer = setTimeout(() => el.classList.remove("show"), 1200);
}

function setMode(mode) {
  S.mode = mode;
  document.body.classList.remove("mode-landing", "mode-single", "mode-presenter");
  document.body.classList.add(`mode-${mode}`);
  if (mode === "presenter") timer.tickStart();
  else timer.tickStop();
  render({ counter: false });
}

// ---------- presenter mode ----------

const audience = new AudienceLink({
  getDeck: () => S.deck,
  getState: () => ({ page: S.page, blank: S.blank, pointer: S.laser ? S.pointer : null }),
  onKey: (m) => {
    // Fullscreen and help are local to the audience window; Ctrl/⌘ O isn't forwarded.
    remoteKeys(m);
  },
  onClick: () => dispatch({ type: "next" }),
  onStatus: (connected) => {
    const el = $("audience-status");
    el.textContent = connected ? "● Audience" : "○ Audience";
    el.classList.toggle("off", !connected);
    $("audience-hint").hidden = connected || S.mode !== "presenter";
  },
});

function togglePresenter() {
  if (!S.deck) return;
  if (S.mode === "presenter" && audience.isOpen) {
    audience.close();
    S.blank = null;
    setMode("single");
    return;
  }
  const { audienceW, audienceH } = prefs.get();
  const { w, h } = aspectBox(audienceW, audienceH);
  const ok = audience.open({ width: w, height: h });
  if (!ok) {
    toast("Pop-up blocked. Allow pop-ups for this site (icon at the right of the address bar), then press P again.", 8000);
    return;
  }
  $("audience-hint").hidden = true;
  if (S.mode !== "presenter") {
    timer.reset();
    setMode("presenter");
  }
}

/** Audience window size matching the deck's first-page aspect ratio, within the saved size. */
function aspectBox(maxW, maxH) {
  const ratio = S.aspect || 16 / 9;
  return ratio >= maxW / maxH ? { w: maxW, h: Math.round(maxW / ratio) } : { w: Math.round(maxH * ratio), h: maxH };
}

const timer = {
  startedAt: null,
  accumulated: 0,
  running: false,
  interval: 0,
  elapsed() {
    return this.accumulated + (this.running ? Date.now() - this.startedAt : 0);
  },
  startIfIdle() {
    if (!this.running && this.accumulated === 0) this.start();
  },
  start() {
    this.startedAt = Date.now();
    this.running = true;
    this.paint();
  },
  toggle() {
    if (this.running) {
      this.accumulated = this.elapsed();
      this.running = false;
    } else this.start();
    this.paint();
  },
  reset() {
    this.accumulated = 0;
    this.running = false;
    this.paint();
  },
  tickStart() {
    clearInterval(this.interval);
    this.interval = setInterval(() => this.paint(), 500);
    this.paint();
  },
  tickStop() {
    clearInterval(this.interval);
  },
  paint() {
    const s = Math.floor(this.elapsed() / 1000);
    const hh = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    const el = $("timer");
    el.textContent = hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
    el.classList.toggle("paused", !this.running && this.accumulated > 0);
    $("clock").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  },
};
$("timer").addEventListener("click", () => timer.toggle());
$("timer-reset").addEventListener("click", () => timer.reset());

// ---------- thumbnails (console strip) & overview grid ----------

let thumbObserver = null;
function buildThumbs() {
  thumbObserver?.disconnect();
  const strip = $("thumbs");
  strip.replaceChildren();
  if (!S.deck) return;
  const queue = S.queue;
  thumbObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const el = en.target;
        thumbObserver.unobserve(el);
        renderThumb(queue, +el.dataset.page, el.querySelector("canvas"), 128, 72).catch(() => {});
      }
    },
    { root: strip, rootMargin: "0px 400px" },
  );
  for (let i = 1; i <= S.deck.numPages; i++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "thumb";
    b.dataset.page = i;
    b.title = `Slide ${i}`;
    b.append(document.createElement("canvas"));
    const num = document.createElement("span");
    num.textContent = i;
    b.append(num);
    b.addEventListener("click", () => goTo(i));
    strip.append(b);
    thumbObserver.observe(b);
  }
}

function highlightThumb() {
  const strip = $("thumbs");
  strip.querySelector(".thumb.current")?.classList.remove("current");
  const el = strip.children[S.page - 1];
  if (el) {
    el.classList.add("current");
    el.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }
}

let gridSel = 1;
let gridObserver = null;
function openGrid() {
  if (!S.deck) return;
  const grid = $("grid");
  const items = $("grid-items");
  gridObserver?.disconnect();
  items.replaceChildren();
  const queue = S.queue;
  gridObserver = new IntersectionObserver(
    (entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        gridObserver.unobserve(en.target);
        renderThumb(queue, +en.target.dataset.page, en.target.querySelector("canvas"), 240, 135).catch(() => {});
      }
    },
    { root: grid, rootMargin: "300px 0px" },
  );
  for (let i = 1; i <= S.deck.numPages; i++) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "grid-item";
    b.dataset.page = i;
    const box = document.createElement("div");
    box.className = "grid-thumb";
    box.append(document.createElement("canvas"));
    const num = document.createElement("span");
    num.textContent = i;
    b.append(box, num);
    b.addEventListener("click", () => {
      closeGrid();
      goTo(i);
    });
    items.append(b);
    gridObserver.observe(b);
  }
  grid.hidden = false;
  gridSelect(S.page);
}

function closeGrid() {
  $("grid").hidden = true;
  gridObserver?.disconnect();
  $("grid-items").replaceChildren();
}

function gridSelect(n) {
  const items = $("grid-items");
  gridSel = Math.max(1, Math.min(S.deck.numPages, n));
  items.querySelector(".grid-item.selected")?.classList.remove("selected");
  const el = items.children[gridSel - 1];
  el?.classList.add("selected");
  el?.scrollIntoView({ block: "nearest" });
}

function gridColumns() {
  const items = [...$("grid-items").children];
  if (items.length < 2) return 1;
  const top = items[0].offsetTop;
  const idx = items.findIndex((el) => el.offsetTop !== top);
  return idx === -1 ? items.length : idx;
}

// Grid & help keys take precedence over the normal bindings.
addEventListener(
  "keydown",
  (e) => {
    if (!$("help").hidden && ["Escape", "?", "Enter"].includes(e.key)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      $("help").hidden = true;
      return;
    }
    if ($("grid").hidden) return;
    const cols = gridColumns();
    const map = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowDown: cols,
      ArrowUp: -cols,
      PageDown: cols * 3,
      PageUp: -cols * 3,
    };
    let handled = true;
    if (e.key in map) gridSelect(gridSel + map[e.key]);
    else if (e.key === "Home") gridSelect(1);
    else if (e.key === "End") gridSelect(S.deck.numPages);
    else if (e.key === "Enter" || e.key === " ") {
      closeGrid();
      goTo(gridSel);
    } else if (["Escape", "g", "G", "o", "O"].includes(e.key)) closeGrid();
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  },
  { capture: true },
);

// ---------- laser pointer ----------

function bindLaser(surface, view, dot) {
  const move = (e) => {
    if (!S.laser) return;
    const r = view.slideRect();
    if (!r) return;
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) {
      S.pointer = null;
      dot.hidden = true;
    } else {
      S.pointer = { x, y };
      dot.hidden = false;
      const host = surface.getBoundingClientRect();
      dot.style.transform = `translate(${e.clientX - host.left}px, ${e.clientY - host.top}px)`;
    }
    audience.sendState();
  };
  surface.addEventListener("mousemove", move);
  surface.addEventListener("mouseleave", () => {
    if (!S.laser) return;
    S.pointer = null;
    dot.hidden = true;
    audience.sendState();
  });
}
bindLaser($("stage"), stageView, $("stage-laser"));
bindLaser($("console").querySelector(".console-current"), consoleView, $("console-laser"));

function toggleLaser() {
  S.laser = !S.laser;
  document.body.classList.toggle("laser-on", S.laser);
  if (!S.laser) {
    S.pointer = null;
    $("stage-laser").hidden = $("console-laser").hidden = true;
  }
  audience.sendState();
}

// ---------- resume ----------

function offerResume(page) {
  S.resumeOffer = page;
  toast(`Resume at slide ${page}? Press Enter.`, 5000, () => dismissResume(), {
    label: "Resume",
    run: () => {
      const p = S.resumeOffer;
      dismissResume();
      if (p) goTo(p, { fromUser: false });
    },
  });
}
function dismissResume() {
  if (!S.resumeOffer) return;
  S.resumeOffer = null;
  hideToast();
}

// ---------- actions ----------

function dispatch(action, e) {
  // Accept the resume offer with Enter.
  if (S.resumeOffer && e?.key === "Enter" && action.type === "next") {
    const p = S.resumeOffer;
    dismissResume();
    goTo(p, { fromUser: false });
    return;
  }
  switch (action.type) {
    case "open":
      openPicker();
      return;
    case "help":
      $("help").hidden = !$("help").hidden;
      return;
    case "fullscreen":
      toggleFullscreen(document);
      return;
  }
  if (!S.deck) return;
  switch (action.type) {
    case "next":
    case "prev":
      // While blanked, next/prev only bring the slide back (like PowerPoint).
      if (S.blank) {
        S.blank = null;
        render({ counter: false });
      } else goTo(S.page + (action.type === "next" ? 1 : -1));
      break;
    case "first":
      goTo(1);
      break;
    case "last":
      goTo(S.deck.numPages);
      break;
    case "goto":
      goTo(action.page);
      break;
    case "blank":
      S.blank = S.blank === action.color ? null : action.color;
      render({ counter: false });
      break;
    case "presenter":
      togglePresenter();
      break;
    case "grid":
      $("grid").hidden ? openGrid() : closeGrid();
      break;
    case "laser":
      toggleLaser();
      break;
    case "timerToggle":
      timer.toggle();
      break;
    case "timerReset":
      timer.reset();
      break;
    case "escape":
      if (S.resumeOffer) dismissResume();
      break;
  }
}

const showDigits = (b) => {
  const el = $("digits");
  el.hidden = !b;
  el.textContent = b ? `Go to ${b}` : "";
};
const localKeys = createKeyHandler(dispatch, { onDigits: showDigits });
bindKeys(window, localKeys);
const remoteKeys = createKeyHandler(
  (action, e) => {
    if (["fullscreen", "help", "open"].includes(action.type)) return;
    dispatch(action, e);
  },
  { onDigits: showDigits },
);

bindWheel($("stage"), dispatch);
bindWheel($("console").querySelector(".console-current"), dispatch);
$("stage").addEventListener("click", (e) => {
  if (e.button === 0 && S.deck) dispatch({ type: "next" });
});
autoHideCursor(document, prefs.get().cursorHideMs);

// ---------- toast & errors ----------

let toastTimer = 0;
let toastOnHide = null;
function toast(text, ms = 3000, onHide = null, action = null) {
  const el = $("toast");
  el.replaceChildren(document.createTextNode(text));
  if (action) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = action.label;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      action.run();
    });
    el.append(b);
  }
  el.hidden = false;
  toastOnHide = onHide;
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(hideToast, ms);
}
function hideToast() {
  clearTimeout(toastTimer);
  $("toast").hidden = true;
  const cb = toastOnHide;
  toastOnHide = null;
  cb?.();
}

function showError(msg) {
  if (S.mode === "landing") {
    const el = $("landing-error");
    el.textContent = msg;
    el.hidden = false;
  } else {
    toast(msg, 6000);
  }
}

// ---------- install & updates ----------

let installPrompt = null;
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  $("install-btn").hidden = false;
});
$("install-btn").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("install-btn").hidden = true;
});
addEventListener("appinstalled", () => ($("install-btn").hidden = true));

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    const offerUpdate = (worker) => {
      if (!navigator.serviceWorker.controller) return; // first install, nothing to update
      toast("Update available.", 0, null, {
        label: "Reload",
        run: () => worker.postMessage({ t: "skipWaiting" }),
      });
    };
    if (reg.waiting) offerUpdate(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => {
        if (w.state === "installed") offerUpdate(w);
      });
    });
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      location.reload();
    });
    // Check for updates every hour while the app is open.
    setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
  } catch (err) {
    console.warn("Service worker registration failed", err);
  }
}

// ---------- boot ----------

const versionText = `Version ${IS_DEV ? "dev" : BUILD_ID} · PDF.js 6.5.438`;
$("landing-version").textContent = versionText;
$("help-version").textContent = versionText;
refreshRecent();
registerServiceWorker();
loadFromUrlParam();

// Debug handle for tests and the console.
window.pdfslides = { state: S, goTo, loadBytes };
