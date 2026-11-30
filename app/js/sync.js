// Presenter <-> audience messaging over BroadcastChannel.
//
// Each presenter session has a random id, passed to the audience in the URL hash, so two
// presenter windows never talk to each other's audience.
//
// presenter -> audience: {t:"deck", name, bytes, deckKey} | {t:"state", seq, page, blank, pointer} | {t:"close"}
// audience  -> presenter: {t:"hello", haveDeck} | {t:"key", key, code, shiftKey} | {t:"click", button} | {t:"bye"}

const CHANNEL = "pdfslides";

export class AudienceLink {
  /**
   * @param {{getDeck: () => any, getState: () => object, onKey: (k) => void, onClick: () => void,
   *          onStatus: (connected: boolean) => void}} hooks
   */
  constructor(hooks) {
    this.hooks = hooks;
    this.session = crypto.randomUUID();
    this.win = null;
    this.connected = false;
    this.seq = 0;
    this.sentDeckKey = null;
    this.ch = new BroadcastChannel(CHANNEL);
    this.ch.onmessage = (e) => this._onMessage(e.data);
    this._poll = setInterval(() => this._checkClosed(), 1000);
  }

  get isOpen() {
    return !!this.win && !this.win.closed;
  }

  /** Must be called from a user gesture. Returns false if the popup was blocked. */
  open({ width, height }) {
    if (this.isOpen) {
      this.win.focus();
      return true;
    }
    const url = new URL("audience.html", location.href);
    url.hash = `s=${this.session}`;
    const left = Math.max(0, (screen.availWidth - width) / 2);
    const top = Math.max(0, (screen.availHeight - height) / 2);
    this.win = window.open(
      url.href,
      `pdfslides-audience-${this.session}`,
      `popup,width=${Math.round(width)},height=${Math.round(height)},left=${Math.round(left)},top=${Math.round(top)}`,
    );
    this.sentDeckKey = null;
    return !!this.win;
  }

  close() {
    this._post({ t: "close" });
    try {
      this.win?.close();
    } catch {
      /* ignore */
    }
    this.win = null;
    this._setConnected(false);
  }

  /** Send the deck (bytes are structured-cloned) if the audience doesn't have it yet. */
  sendDeck(force = false) {
    const deck = this.hooks.getDeck();
    if (!deck || !this.connected) return;
    if (!force && this.sentDeckKey === deck.key) return;
    this.sentDeckKey = deck.key;
    this._post({ t: "deck", name: deck.name, deckKey: deck.key, bytes: deck.bytes });
  }

  sendState() {
    if (!this.connected) return;
    this._post({ t: "state", seq: ++this.seq, ...this.hooks.getState() });
  }

  _post(msg) {
    this.ch.postMessage({ ...msg, s: this.session, from: "presenter" });
  }

  _onMessage(m) {
    if (!m || m.s !== this.session || m.from !== "audience") return;
    switch (m.t) {
      case "hello":
        this._setConnected(true);
        if (!m.haveDeck || m.deckKey !== this.hooks.getDeck()?.key) this.sendDeck(true);
        this.sendState();
        break;
      case "bye":
        this._setConnected(false);
        break;
      case "key":
        this.hooks.onKey(m);
        break;
      case "click":
        this.hooks.onClick(m);
        break;
    }
  }

  _checkClosed() {
    if (this.win && this.win.closed) {
      this.win = null;
      this._setConnected(false);
    }
  }

  _setConnected(v) {
    if (v === this.connected) return;
    this.connected = v;
    if (!v) this.sentDeckKey = null;
    this.hooks.onStatus(v);
  }
}

export class PresenterClient {
  /**
   * @param {string} session
   * @param {{onDeck: (m) => void, onState: (m) => void, onClose: () => void}} hooks
   */
  constructor(session, hooks) {
    this.session = session;
    this.hooks = hooks;
    this.lastSeq = -1;
    this.deckKey = null;
    this.ch = new BroadcastChannel(CHANNEL);
    this.ch.onmessage = (e) => this._onMessage(e.data);
    this._hello = setInterval(() => this.hello(), 1000);
    this.hello();
    addEventListener("pagehide", () => this._post({ t: "bye" }));
  }

  hello() {
    this._post({ t: "hello", haveDeck: !!this.deckKey, deckKey: this.deckKey });
  }

  key(e) {
    this._post({ t: "key", key: e.key, code: e.code, shiftKey: e.shiftKey });
  }

  click(button = 0) {
    this._post({ t: "click", button });
  }

  _post(msg) {
    this.ch.postMessage({ ...msg, s: this.session, from: "audience" });
  }

  _onMessage(m) {
    if (!m || m.s !== this.session || m.from !== "presenter") return;
    // Any presenter message means we're connected; stop the hello loop.
    clearInterval(this._hello);
    switch (m.t) {
      case "deck":
        this.deckKey = m.deckKey;
        this.lastSeq = -1;
        this.hooks.onDeck(m);
        break;
      case "state":
        if (m.seq <= this.lastSeq) return;
        this.lastSeq = m.seq;
        this.hooks.onState(m);
        break;
      case "close":
        this.hooks.onClose();
        break;
    }
  }
}
