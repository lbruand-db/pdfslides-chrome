// Local-only persistence: preferences, resume position, recent decks.
// Nothing here ever leaves the browser.

const NS = "pdfslides:";
const MAX_RECENT = 10;
const MAX_OPFS_BYTES = 500 * 1024 * 1024;

const DEFAULT_PREFS = {
  fade: false,
  cursorHideMs: 2000,
  audienceW: 1280,
  audienceH: 720,
  rememberRecent: true,
};

function lsGet(k) {
  try {
    const v = localStorage.getItem(NS + k);
    return v == null ? null : JSON.parse(v);
  } catch {
    return null;
  }
}
function lsSet(k, v) {
  try {
    localStorage.setItem(NS + k, JSON.stringify(v));
  } catch {
    /* storage unavailable: ignore */
  }
}

export const prefs = {
  get() {
    return { ...DEFAULT_PREFS, ...(lsGet("prefs") || {}) };
  },
  set(patch) {
    lsSet("prefs", { ...this.get(), ...patch });
  },
};

export const positions = {
  get(deckKey) {
    return lsGet(`pos:${deckKey}`)?.page ?? null;
  },
  set(deckKey, page) {
    lsSet(`pos:${deckKey}`, { page, at: Date.now() });
  },
};

// ---- IndexedDB (recent decks metadata + file handles) ----

let dbPromise = null;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open("pdfslides", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("recent", { keyPath: "key" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction("recent", mode);
    const store = t.objectStore("recent");
    let result;
    Promise.resolve(fn(store)).then((r) => (result = r));
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const reqP = (r) =>
  new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });

// ---- OPFS (copies of decks that have no file handle, e.g. from <input type=file>) ----

async function opfsDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("decks", { create: true });
}

async function opfsName(key) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return (
    [...new Uint8Array(digest)]
      .slice(0, 16)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("") + ".pdf"
  );
}

async function opfsWrite(name, bytes) {
  const dir = await opfsDir();
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
}

async function opfsRemove(name) {
  try {
    const dir = await opfsDir();
    await dir.removeEntry(name);
  } catch {
    /* already gone */
  }
}

export const recent = {
  async list() {
    try {
      const all = await tx("readonly", (s) => reqP(s.getAll()));
      return (all || []).sort((a, b) => b.openedAt - a.openedAt);
    } catch {
      return [];
    }
  },

  /**
   * Remember a deck. Uses the file handle when we have one, otherwise copies the bytes to OPFS.
   * @returns {Promise<string|null>} a warning message if the deck could not be stored.
   */
  async remember(deck, { handle = null, thumb = null } = {}) {
    if (!prefs.get().rememberRecent) return null;
    let warning = null;
    const entry = {
      key: deck.key,
      name: deck.name,
      size: deck.size,
      lastModified: deck.lastModified,
      pages: deck.numPages,
      openedAt: Date.now(),
      thumb,
      handle: null,
      opfs: null,
    };
    try {
      const prev = await tx("readonly", (s) => reqP(s.get(deck.key)));
      if (handle) {
        entry.handle = handle;
        if (prev?.opfs) await opfsRemove(prev.opfs);
      } else if (prev?.handle) {
        entry.handle = prev.handle;
      } else {
        try {
          entry.opfs = await opfsName(deck.key);
          if (prev?.opfs !== entry.opfs) await opfsWrite(entry.opfs, deck.bytes);
        } catch (err) {
          console.warn("Could not store deck copy", err);
          entry.opfs = null;
          warning = "Not enough storage to keep a copy of this deck in Recent decks.";
        }
      }
      if (!entry.handle && !entry.opfs) return warning;
      await tx("readwrite", (s) => s.put(entry));
      await this._evict();
    } catch (err) {
      console.warn("Could not update recent decks", err);
    }
    return warning;
  },

  async _evict() {
    const all = await this.list();
    let opfsBytes = 0;
    const drop = [];
    all.forEach((e, i) => {
      if (e.opfs) opfsBytes += e.size;
      if (i >= MAX_RECENT || (e.opfs && opfsBytes > MAX_OPFS_BYTES)) drop.push(e);
    });
    for (const e of drop) await this.remove(e.key);
  },

  async remove(key) {
    const e = await tx("readonly", (s) => reqP(s.get(key)));
    if (e?.opfs) await opfsRemove(e.opfs);
    await tx("readwrite", (s) => s.delete(key));
  },

  async clear() {
    for (const e of await this.list()) await this.remove(e.key);
  },

  /** Load a recent deck's file. Must be called from a user gesture (permission prompt). */
  async load(entry) {
    if (entry.handle) {
      const h = entry.handle;
      let perm = await h.queryPermission?.({ mode: "read" });
      if (perm !== "granted") perm = await h.requestPermission?.({ mode: "read" });
      if (perm && perm !== "granted") throw new Error("Permission to read the file was denied.");
      return { file: await h.getFile(), handle: h };
    }
    if (entry.opfs) {
      const dir = await opfsDir();
      const fh = await dir.getFileHandle(entry.opfs);
      const f = await fh.getFile();
      return {
        file: new File([f], entry.name, { type: "application/pdf", lastModified: entry.lastModified }),
        handle: null,
      };
    }
    throw new Error("This deck is no longer available.");
  },
};
