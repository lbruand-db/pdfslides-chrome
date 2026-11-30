// PDF loading: a thin wrapper around PDF.js.
import * as pdfjs from "../vendor/pdfjs/pdf.min.mjs";

const VENDOR = new URL("../vendor/pdfjs/", import.meta.url);
pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", VENDOR).href;

export class PasswordCancelled extends Error {}

/**
 * Open a PDF from bytes.
 * @param {Uint8Array} bytes  kept intact (PDF.js gets a copy, since it detaches its input)
 * @param {{name: string, size?: number, lastModified?: number}} meta
 * @param {{askPassword?: (incorrect: boolean) => string | null}} [opts]
 */
export async function openDeck(bytes, meta, opts = {}) {
  const askPassword = opts.askPassword ?? defaultAskPassword;
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    cMapUrl: new URL("cmaps/", VENDOR).href,
    cMapPacked: true,
    standardFontDataUrl: new URL("standard_fonts/", VENDOR).href,
    wasmUrl: new URL("wasm/", VENDOR).href,
    iccUrl: new URL("iccs/", VENDOR).href,
    disableWorkerRendering: true,
    enableXfa: false,
  });
  let cancelled = false;
  task.onPassword = (update, reason) => {
    const pw = askPassword(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
    if (pw == null) {
      cancelled = true;
      task.destroy();
      return;
    }
    update(pw);
  };
  try {
    const doc = await task.promise;
    return new Deck(doc, task, bytes, meta);
  } catch (err) {
    if (cancelled) throw new PasswordCancelled("Password entry cancelled");
    throw err;
  }
}

function defaultAskPassword(incorrect) {
  return window.prompt(
    incorrect ? "Incorrect password. Try again:" : "This PDF is password-protected. Password:",
  );
}

export class Deck {
  constructor(doc, task, bytes, meta) {
    this.doc = doc;
    this.task = task;
    this.bytes = bytes;
    this.name = meta.name || "Untitled.pdf";
    this.size = meta.size ?? bytes.byteLength;
    this.lastModified = meta.lastModified ?? 0;
    this.key = `${this.name}|${this.size}|${this.lastModified}`;
    this.numPages = doc.numPages;
    this._pages = new Map();
    this._links = new Map();
  }

  /** @returns {Promise<import("../vendor/pdfjs/pdf.min.mjs").PDFPageProxy>} 1-based */
  getPage(n) {
    let p = this._pages.get(n);
    if (!p) {
      p = this.doc.getPage(n);
      this._pages.set(n, p);
    }
    return p;
  }

  /** Link annotations of a page: [{rect, url?, dest?}] in PDF user space. */
  getLinks(n) {
    let p = this._links.get(n);
    if (!p) {
      p = this.getPage(n)
        .then((page) => page.getAnnotations({ intent: "display" }))
        .then((annots) =>
          annots
            .filter((a) => a.subtype === "Link" && (a.url || a.dest))
            .map((a) => ({ rect: a.rect, url: a.url || null, dest: a.dest || null })),
        )
        .catch(() => []);
      this._links.set(n, p);
    }
    return p;
  }

  /** Resolve a link destination to a 1-based page number, or null. */
  async resolveDest(dest) {
    try {
      const explicit = typeof dest === "string" ? await this.doc.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || !explicit.length) return null;
      const ref = explicit[0];
      const idx = typeof ref === "object" ? await this.doc.getPageIndex(ref) : ref;
      return Number.isInteger(idx) ? idx + 1 : null;
    } catch {
      return null;
    }
  }

  /** Frees the document and its worker. Never throws. */
  destroy() {
    this.task.destroy().catch(() => {});
  }
}
