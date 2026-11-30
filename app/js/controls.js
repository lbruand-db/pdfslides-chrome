// Keyboard / clicker / wheel input -> high-level actions.
//
// Actions: {type: "next"|"prev"|"first"|"last"|"goto"(page)|"blank"(color)|"fullscreen"|
//           "presenter"|"grid"|"laser"|"timerToggle"|"timerReset"|"help"|"open"|"escape"|
//           "digits"(text)}

/** Map a KeyboardEvent-like {key, code, shiftKey, ctrlKey, metaKey, altKey} to an action. */
export function keyToAction(e, digitBuffer = "") {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && (e.key === "o" || e.key === "O")) return { type: "open" };
  if (mod || e.altKey) return null;

  if (/^[0-9]$/.test(e.key)) return { type: "digits", text: digitBuffer + e.key };

  switch (e.key) {
    case "Enter":
      if (digitBuffer) return { type: "goto", page: parseInt(digitBuffer, 10) };
      return { type: "next" };
    case "ArrowRight":
    case "ArrowDown":
    case "PageDown":
    case "n":
    case "N":
    case "l":
    case "L":
      return { type: "next" };
    case " ":
      return { type: e.shiftKey ? "prev" : "next" };
    case "ArrowLeft":
    case "ArrowUp":
    case "PageUp":
    case "Backspace":
    case "h":
    case "H":
      return { type: "prev" };
    case "Home":
      return { type: "first" };
    case "End":
      return { type: "last" };
    case "b":
    case "B":
    case ".":
      return { type: "blank", color: "black" };
    case "w":
    case "W":
    case ",":
      return { type: "blank", color: "white" };
    case "f":
    case "F":
      return { type: "fullscreen" };
    case "p":
    case "P":
      return { type: "presenter" };
    case "g":
    case "G":
    case "o":
    case "O":
      return { type: "grid" };
    case "z":
    case "Z":
      return { type: "laser" };
    case "t":
    case "T":
      return { type: "timerToggle" };
    case "r":
    case "R":
      return { type: "timerReset" };
    case "?":
      return { type: "help" };
    case "Escape":
      return { type: "escape" };
  }
  return null;
}

function isTypingTarget(t) {
  return t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
}

/**
 * Create a key handler that turns key events into actions, keeping the "type digits then
 * Enter" buffer (reset after 3 s or by any other key). Works with real KeyboardEvents and
 * with plain {key, shiftKey} objects forwarded from the audience window.
 * @returns {(e) => boolean} true if the key was handled
 */
export function createKeyHandler(dispatch, { onDigits } = {}) {
  let buffer = "";
  let timer = 0;
  const setBuffer = (b) => {
    buffer = b;
    clearTimeout(timer);
    if (b) timer = setTimeout(() => setBuffer(""), 3000);
    onDigits?.(b);
  };
  return (e) => {
    const action = keyToAction(e, buffer);
    if (!action) return false;
    if (action.type === "digits") {
      setBuffer(action.text.slice(-4));
      return true;
    }
    if (buffer) setBuffer("");
    if (e.repeat && !["next", "prev"].includes(action.type)) return true;
    dispatch(action, e);
    return true;
  };
}

/** Listen for keys on a window, ignoring keys typed into form fields. */
export function bindKeys(win, handler) {
  win.addEventListener("keydown", (e) => {
    if (isTypingTarget(e.target)) return;
    if (handler(e)) e.preventDefault();
  });
}

/** One slide per wheel gesture: fires, then locks until the wheel has been quiet for 250 ms. */
export function bindWheel(el, dispatch) {
  let locked = false;
  let quiet = 0;
  let acc = 0;
  el.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey) return; // pinch-zoom
      e.preventDefault();
      clearTimeout(quiet);
      quiet = setTimeout(() => {
        locked = false;
        acc = 0;
      }, 250);
      if (locked) return;
      acc += Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (Math.abs(acc) >= 30) {
        locked = true;
        dispatch({ type: acc > 0 ? "next" : "prev" });
      }
    },
    { passive: false },
  );
}

/** Adds `cursor-idle` to body after `ms` of no mouse movement. */
export function autoHideCursor(doc, ms = 2000) {
  let t = 0;
  const wake = () => {
    doc.body.classList.remove("cursor-idle");
    clearTimeout(t);
    t = setTimeout(() => doc.body.classList.add("cursor-idle"), ms);
  };
  doc.addEventListener("mousemove", wake);
  doc.addEventListener("mousedown", wake);
  wake();
}

export function toggleFullscreen(doc) {
  if (doc.fullscreenElement) doc.exitFullscreen().catch(() => {});
  else doc.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
}
