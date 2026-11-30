// Rendering: a per-window priority render queue with bitmap caches, plus SlideView,
// which shows one page fit-to-contain inside a container element.

export const PRIORITY = { current: 0, next: 1, prefetch: 2, thumb: 3 };

class LRU {
  constructor(max) {
    this.max = max;
    this.map = new Map();
  }
  get(k) {
    const v = this.map.get(k);
    if (v) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k, v) {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) {
      const [oldK, oldV] = this.map.entries().next().value;
      this.map.delete(oldK);
      oldV.close?.();
    }
  }
  clear() {
    for (const v of this.map.values()) v.close?.();
    this.map.clear();
  }
}

const abortError = () => new DOMException("Render aborted", "AbortError");

/** Renders pages of one deck, one at a time, highest priority first. */
export class RenderQueue {
  constructor(deck, { slideCache = 10, thumbCache = 400 } = {}) {
    this.deck = deck;
    this.caches = { slide: new LRU(slideCache), thumb: new LRU(thumbCache) };
    this.jobs = new Map(); // key -> job (queued or active)
    this.active = null;
    this.sizes = new Map(); // page -> Promise<{w,h}>
    this.destroyed = false;
  }

  /** Page size in CSS px at scale 1, rotation applied. */
  pageSize(n) {
    let p = this.sizes.get(n);
    if (!p) {
      p = this.deck.getPage(n).then((page) => {
        const vp = page.getViewport({ scale: 1 });
        return { w: vp.width, h: vp.height };
      });
      this.sizes.set(n, p);
    }
    return p;
  }

  static key(page, pw, ph) {
    return `${page}|${pw}x${ph}`;
  }

  peek(page, pw, ph, cache = "slide") {
    return this.caches[cache].get(RenderQueue.key(page, pw, ph));
  }

  /**
   * @returns {Promise<ImageBitmap>}
   * @param {{page:number, pw:number, ph:number, priority:number, cache?:'slide'|'thumb', signal?:AbortSignal}} req
   */
  request({ page, pw, ph, priority, cache = "slide", signal }) {
    if (this.destroyed) return Promise.reject(abortError());
    const key = RenderQueue.key(page, pw, ph);
    const hit = this.caches[cache].get(key);
    if (hit) return Promise.resolve(hit);

    let job = this.jobs.get(key);
    if (!job) {
      let resolve, reject;
      const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
      job = { key, page, pw, ph, cache, priority, promise, resolve, reject, holders: 0, task: null };
      this.jobs.set(key, job);
    } else {
      job.priority = Math.min(job.priority, priority);
    }
    job.holders++;

    const out = new Promise((res, rej) => {
      job.promise.then(res, rej);
      if (signal) {
        const onAbort = () => {
          rej(abortError());
          this._release(job);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
        job.promise.finally(() => signal.removeEventListener("abort", onAbort)).catch(() => {});
      }
    });
    queueMicrotask(() => this._pump());
    return out;
  }

  _release(job) {
    job.holders--;
    if (job.holders > 0) return;
    if (this.active === job) {
      // Detach so a new request for the same key starts a fresh job.
      if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
      job.cancelled = true;
      job.task?.cancel();
    } else if (this.jobs.get(job.key) === job) {
      this.jobs.delete(job.key);
      job.reject(abortError());
    }
  }

  async _pump() {
    if (this.active || this.destroyed) return;
    let best = null;
    for (const j of this.jobs.values()) if (!best || j.priority < best.priority) best = j;
    if (!best) return;
    this.active = best;
    try {
      const bmp = await this._render(best);
      this.caches[best.cache].set(best.key, bmp);
      best.resolve(bmp);
    } catch (err) {
      best.reject(err);
    } finally {
      if (this.jobs.get(best.key) === best) this.jobs.delete(best.key);
      this.active = null;
      if (!this.destroyed) this._pump();
    }
  }

  async _render(job) {
    const page = await this.deck.getPage(job.page);
    if (job.cancelled) throw abortError();
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: job.pw / base.width });
    const canvas = document.createElement("canvas");
    canvas.width = job.pw;
    canvas.height = job.ph;
    job.task = page.render({ canvas, viewport });
    try {
      await job.task.promise;
    } catch (err) {
      if (err?.name === "RenderingCancelledException") throw abortError();
      throw err;
    }
    const bmp = await createImageBitmap(canvas);
    canvas.width = canvas.height = 0;
    return bmp;
  }

  destroy() {
    this.destroyed = true;
    this.active?.task?.cancel();
    for (const j of this.jobs.values()) j.reject(abortError());
    this.jobs.clear();
    this.caches.slide.clear();
    this.caches.thumb.clear();
  }
}

/** Fit a w×h box into cw×ch, preserving aspect. */
export function fit(w, h, cw, ch) {
  const s = Math.min(cw / w, ch / h);
  return { cssW: w * s, cssH: h * s, scale: s };
}

/**
 * Shows one page of the deck in a container, centered and fit-to-contain.
 * Keeps showing the previous page until the new one is rendered (no blank frames).
 */
export class SlideView {
  /**
   * @param {HTMLElement} el container
   * @param {{priority?: number, links?: boolean, onLink?: (link) => void, onRendered?: (page:number) => void}} [opts]
   */
  constructor(el, opts = {}) {
    this.el = el;
    this.opts = opts;
    this.priority = opts.priority ?? PRIORITY.current;
    this.queue = null;
    this.page = 0;
    this.drawn = null; // {page, pw, ph}
    this._abort = null;
    this._gen = 0;

    el.classList.add("slide-view");
    this.frame = document.createElement("div");
    this.frame.className = "slide-frame";
    this.canvas = document.createElement("canvas");
    this.canvas.className = "slide-canvas";
    this.linkLayer = document.createElement("div");
    this.linkLayer.className = "link-layer";
    this.frame.append(this.canvas, this.linkLayer);
    el.append(this.frame);
    this.frame.hidden = true;

    let t = 0;
    this._ro = new ResizeObserver(() => {
      this._layoutOnly();
      clearTimeout(t);
      t = setTimeout(() => this.refresh(), 80);
    });
    this._ro.observe(el);
    this._watchDpr();
  }

  _watchDpr() {
    const mq = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    mq.addEventListener(
      "change",
      () => {
        this.refresh();
        this._watchDpr();
      },
      { once: true },
    );
  }

  setQueue(queue) {
    this.queue = queue;
    this.page = 0;
    this.drawn = null;
    this.frame.hidden = true;
    this.linkLayer.replaceChildren();
  }

  clear() {
    this.setQueue(null);
  }

  refresh() {
    if (this.page) this.show(this.page, { force: true });
  }

  /** Rect of the visible slide in viewport coords (for the laser pointer). */
  slideRect() {
    return this.frame.hidden ? null : this.frame.getBoundingClientRect();
  }

  async _target(n) {
    const { w, h } = await this.queue.pageSize(n);
    const cw = this.el.clientWidth;
    const ch = this.el.clientHeight;
    if (!cw || !ch) return null;
    const { cssW, cssH } = fit(w, h, cw, ch);
    const dpr = devicePixelRatio || 1;
    return {
      w,
      h,
      cssW,
      cssH,
      pw: Math.max(1, Math.round(cssW * dpr)),
      ph: Math.max(1, Math.round(cssH * dpr)),
    };
  }

  /** Resize the frame immediately (CSS-scaled) so resizes never look wrong, only briefly soft. */
  async _layoutOnly() {
    if (!this.page || !this.queue) return;
    const t = await this._target(this.page);
    if (t) this._sizeFrame(t);
  }

  _sizeFrame(t) {
    this.frame.style.width = `${t.cssW}px`;
    this.frame.style.height = `${t.cssH}px`;
  }

  async show(n, { force = false } = {}) {
    if (!this.queue) return;
    if (!force && n === this.page && this.drawn?.page === n) return;
    const queue = this.queue;
    this.page = n;
    const gen = ++this._gen;
    this._abort?.abort();
    const ac = (this._abort = new AbortController());

    const t = await this._target(n);
    if (!t || gen !== this._gen) return;
    let bmp = queue.peek(n, t.pw, t.ph);
    if (!bmp) {
      try {
        bmp = await queue.request({ page: n, pw: t.pw, ph: t.ph, priority: this.priority, signal: ac.signal });
      } catch (err) {
        if (err?.name !== "AbortError") console.error(`Render of page ${n} failed`, err);
        return;
      }
    }
    if (gen !== this._gen || queue !== this.queue) return;
    this._draw(n, t, bmp);
    this.opts.onRendered?.(n);
  }

  _draw(n, t, bmp) {
    const c = this.canvas;
    if (c.width !== t.pw || c.height !== t.ph) {
      c.width = t.pw;
      c.height = t.ph;
    }
    this._sizeFrame(t);
    const ctx = c.getContext("2d");
    ctx.drawImage(bmp, 0, 0);
    this.frame.hidden = false;
    const pageChanged = this.drawn?.page !== n;
    this.drawn = { page: n, pw: t.pw, ph: t.ph };
    if (this.opts.links) {
      this._drawLinks(n, t, pageChanged).catch((err) => console.warn(`Links of page ${n} failed`, err));
    }
  }

  async _drawLinks(n, t, pageChanged) {
    if (pageChanged) this.linkLayer.replaceChildren();
    const queue = this.queue;
    const [links, page] = await Promise.all([queue.deck.getLinks(n), queue.deck.getPage(n)]);
    if (this.page !== n || queue !== this.queue) return;
    const vp = page.getViewport({ scale: t.cssW / t.w });
    const nodes = links.map((link) => {
      const [x1, y1] = vp.convertToViewportPoint(link.rect[0], link.rect[1]);
      const [x2, y2] = vp.convertToViewportPoint(link.rect[2], link.rect[3]);
      const a = document.createElement("a");
      a.className = "slide-link";
      a.style.left = `${Math.min(x1, x2)}px`;
      a.style.top = `${Math.min(y1, y2)}px`;
      a.style.width = `${Math.abs(x2 - x1)}px`;
      a.style.height = `${Math.abs(y2 - y1)}px`;
      if (link.url) {
        a.href = link.url;
        a.title = link.url;
      } else {
        a.href = "#";
      }
      a.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.opts.onLink?.(link);
      });
      a.addEventListener("mousedown", (e) => e.stopPropagation());
      return a;
    });
    this.linkLayer.replaceChildren(...nodes);
  }

  /** Warm the cache for neighbors at the same container size. */
  async prefetch(pages) {
    if (!this.queue) return;
    const queue = this.queue;
    const gen = this._gen;
    const signal = this._abort?.signal;
    for (const p of pages) {
      if (p < 1 || p > queue.deck.numPages) continue;
      const t = await this._target(p);
      if (!t || gen !== this._gen || queue !== this.queue) return;
      if (queue.peek(p, t.pw, t.ph)) continue;
      queue
        .request({ page: p, pw: t.pw, ph: t.ph, priority: PRIORITY.prefetch, signal })
        .catch(() => {});
    }
  }

  destroy() {
    this._ro.disconnect();
    this._abort?.abort();
    this.el.replaceChildren();
  }
}

/** Renders a low-res thumbnail of page n into a canvas, fit into boxW×boxH CSS px. */
export async function renderThumb(queue, n, canvas, boxW, boxH, signal) {
  const { w, h } = await queue.pageSize(n);
  const { cssW, cssH } = fit(w, h, boxW, boxH);
  const dpr = devicePixelRatio || 1;
  const pw = Math.max(1, Math.round(cssW * dpr));
  const ph = Math.max(1, Math.round(cssH * dpr));
  const bmp = await queue.request({ page: n, pw, ph, priority: PRIORITY.thumb, cache: "thumb", signal });
  canvas.width = pw;
  canvas.height = ph;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  canvas.getContext("2d").drawImage(bmp, 0, 0);
}
