// Audience window: shows only the slide. All state comes from the presenter.
import { openDeck } from "./deck.js";
import { RenderQueue, SlideView, PRIORITY } from "./renderer.js";
import { autoHideCursor, bindWheel, toggleFullscreen } from "./controls.js";
import { PresenterClient } from "./sync.js";

const $ = (id) => document.getElementById(id);
const session = new URLSearchParams(location.hash.slice(1)).get("s");

const view = new SlideView($("stage-view"), { priority: PRIORITY.current, links: false });
let queue = null;
let page = 1;
let pointer = null;
let loadGen = 0;

function render() {
  if (!queue) return;
  view.show(page).then(() => view.prefetch([page + 1, page - 1, page + 2]));
  drawPointer();
}

function drawPointer() {
  const dot = $("laser");
  const r = view.slideRect();
  if (!pointer || !r) {
    dot.hidden = true;
    return;
  }
  dot.hidden = false;
  dot.style.transform = `translate(${r.left + pointer.x * r.width}px, ${r.top + pointer.y * r.height}px)`;
}

const client = new PresenterClient(session, {
  async onDeck(m) {
    const gen = ++loadGen;
    const bytes = new Uint8Array(m.bytes);
    let deck;
    try {
      deck = await openDeck(bytes, { name: m.name }, { askPassword: () => null });
    } catch (err) {
      console.error("Audience could not open deck", err);
      return;
    }
    if (gen !== loadGen) return deck.destroy();
    deck.key = m.deckKey;
    const old = queue;
    queue = new RenderQueue(deck);
    view.setQueue(queue);
    old?.destroy();
    old?.deck.destroy();
    document.title = `▶ ${deck.name} (Audience)`;
    $("waiting").hidden = true;
    render();
  },
  onState(m) {
    const pageChanged = m.page !== page;
    page = m.page;
    pointer = m.pointer;
    document.body.dataset.blank = m.blank || "";
    if (pageChanged) render();
    else drawPointer();
  },
  onClose() {
    window.close();
  },
});

if (!session) $("waiting").textContent = "Open this window from PDF Slides with P.";

// F is local (fullscreen needs a gesture in this window); everything else goes to the presenter.
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "f" || e.key === "F") {
    e.preventDefault();
    if (!e.repeat) toggleFullscreen(document);
    return;
  }
  if (e.key === "?") return;
  e.preventDefault();
  client.key(e);
});
$("stage").addEventListener("click", (e) => {
  if (e.button === 0) client.click(0);
});
bindWheel($("stage"), (a) =>
  client.key({ key: a.type === "next" ? "PageDown" : "PageUp", code: "", shiftKey: false }),
);
new ResizeObserver(() => drawPointer()).observe($("stage"));
autoHideCursor(document, 2000);
