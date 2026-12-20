# PixelReplay — 16×16 Pixel Art Studio with Time-Lapse Replay

A browser-based pixel art editor built with **pure vanilla HTML, CSS and JavaScript** — no frameworks, no libraries, no build step. The board is a 16×16 grid of DOM elements (CSS Grid), painting is handled with Pointer Events + event delegation, history is a proper branching Undo/Redo stack, and every pixel you paint is recorded so the artwork can be **replayed stroke by stroke** from a blank board.

**Live demo:** <!-- paste your deployed link here -->

![PixelReplay on desktop](screenshots/desktop.png)

![Time-lapse replay in progress](screenshots/replay.png)

## Features

- **16×16 interactive DOM grid** — click or click-and-drag to paint; releasing the pointer outside the grid ends the stroke cleanly (the `pointerup` listener is on `window`, not the grid). Fast drags can't skip cells: `paintLineTo()` interpolates a Bresenham line between pointer positions.
- **Tools** — Brush (`B`), Eraser (`E`), Paint Bucket / flood fill (`F`, breadth-first search), Colour Picker (`I`). Right-click drag always erases.
- **Colour** — a 16-colour "Midnight Ember" palette plus a native `<input type="color">` custom picker with hex readout.
- **Undo / Redo** — buttons plus `Ctrl+Z` / `Ctrl+Y` (and `Ctrl+Shift+Z`). A whole drag counts as **one** undoable stroke, and painting anything new after undoing clears the redo branch.
- **Time-lapse Replay** — redraws every recorded pixel in chronological order at **1×, 2× or 4×** speed, with a progress bar and a Stop button. Editing is locked during playback; speed can be changed mid-replay. **Reset replay start** makes the current artwork the replay's first frame, so only strokes drawn after that point are replayed.
- **Persistence** — the artwork, the full Undo/Redo history and the replay log auto-save to `localStorage` after every action, so a refresh restores everything exactly (including the ability to undo).
- **Clear Board** — empties the board *and resets the replay* to a blank start, so a new drawing's replay never redraws the old one first. It is still undoable, and undoing it restores the old artwork together with its replay.
- **Export PNG** — downloads a crisp 512×512 PNG with a transparent background. (Canvas is used *only* to write the PNG file; the editor itself is 100% DOM grid.)
- **Demo art** — one click loads a sample heart so the replay can be tried immediately.
- **Accessible** — semantic landmarks, labelled controls with `aria-pressed` states, a live status line, visible focus rings, full keyboard painting (arrow keys move a roving focus cell, `Space`/`Enter` paints), touch painting via Pointer Events, a responsive layout, and `prefers-reduced-motion` support.

## How to run

No build step and no dependencies. Either:

- open `index.html` directly in a browser, or
- serve the folder with any static server, e.g. `npx serve .` or VS Code Live Server, or
- deploy the folder as-is to GitHub Pages / Netlify / Vercel.

## Project structure

```
index.html          markup: toolbar, palette, grid container, history/replay panel
style.css           "Midnight Ember" dark theme, CSS Grid board, responsive layout
script.js           all logic (see the data model below)
screenshots/        screenshots used in this README
```

## Data model

Everything lives in four structures in `script.js`:

```js
board      // Array(256) of hex colours, or null for empty. index = row * 16 + column
undoStack  // one entry per committed action: { label, changes: [{ index, prev, next }] }
redoStack  // actions removed by undo(), cleared by any new commit
replayLog  // flat list of single-pixel steps: { index, color }, in painting order
replayBase // snapshot of the board the replay starts from (blank unless reset)
```

All pointer listeners are attached to the **parent grid container** (event delegation) — there are never 256 individual listeners. `pointermove` resolves the cell under the pointer with `document.elementFromPoint()`, because touch/pen pointers are implicitly captured by the first cell touched and would otherwise make drag-painting stick to that cell.

---

## README Questions

### Question 01 — When I drag across 5 cells in one go, what exact data are you pushing to `undoStack`? And if my mouse moves over the same cell twice during that drag, how do you make sure you don't overwrite its original colour?

A drag does **not** push five entries. It pushes **exactly one** entry, when the pointer is released. During the drag, `beginStroke()` creates a temporary `Map` called `currentStroke`, and every cell the pointer crosses is recorded in it by `paintCellInStroke(index)`:

```js
currentStroke.set(index, { index, prev: board[index], next: strokeTarget });
```

On `pointerup`, `endStroke()` converts the map into an array and `commitAction()` pushes a single object onto `undoStack`. Dragging across cells 0–4 with royal blue, where cell 2 was previously crimson and the rest were empty, pushes exactly this:

```js
{
  label: "Paint stroke",
  changes: [
    { index: 0, prev: null,      next: "#4361ee" },
    { index: 1, prev: null,      next: "#4361ee" },
    { index: 2, prev: "#c9184a", next: "#4361ee" },
    { index: 3, prev: null,      next: "#4361ee" },
    { index: 4, prev: null,      next: "#4361ee" }
  ]
}
```

So one `Ctrl+Z` undoes the entire drag at once: `undo()` pops that object and writes each `prev` back into `board` (in reverse order), which restores cell 2 to crimson and empties the others.

The "same cell twice" problem is solved by the `Map` keyed by cell index. In `paintCellInStroke()`:

```js
const existing = currentStroke.get(index);
if (existing) {
  existing.next = strokeTarget;   // refresh ONLY the new colour
} else {
  if (board[index] === strokeTarget) return;  // nothing would change
  currentStroke.set(index, { index, prev: board[index], next: strokeTarget });
}
```

The first time the drag enters a cell, its pre-stroke colour is captured into `prev`. If the pointer crosses that cell again later in the same drag, the map already has an entry, so only `next` is updated — **`prev` is never overwritten**. That is why cell 2 above still remembers `#c9184a` even though the board already shows blue by the time the pointer crosses it the second time. (Cells that already have the target colour are skipped entirely, so painting over your own colour doesn't create empty undo entries.)

### Question 02 — For the replay feature, are you reading from `undoStack` or a separate log? Show me what happens in your code if I change the speed or hit Clear Board while a replay is running.

The replay reads from a **separate log**, `replayLog` — not from `undoStack`. The two structures have different shapes on purpose: an `undoStack` entry groups a whole stroke into one object (so one undo reverses one drag), but the time-lapse needs to animate **pixel by pixel in the exact order they were painted**. So `commitAction()` writes to both: the grouped action goes to `undoStack`, and the same changes are flattened into single-pixel steps appended to `replayLog`:

```js
// in commitAction(label, changes)
undoStack.push({ label, changes });
redoStack = []; // a new edit kills the redo branch
for (const change of changes) {
  replayLog.push({ index: change.index, color: change.next });
}
```

The log is kept in sync with history so the replay always ends on the current artwork: `undo()` trims that action's steps off the end of the log (`replayLog.length -= action.changes.length`), and `redo()` re-appends them. The replay itself never mutates `board` — `startReplay()` paints only the DOM cells from `replayBase` (the blank board, or the snapshot taken by **Reset replay start**), `replayStep()` paints one logged pixel at a time, and `stopReplay()` simply re-renders the real board, so stopping mid-replay leaves the artwork untouched.

Clearing the board resets the replay too: `clearBoard()` stores the previous `replayBase`/`replayLog` on its undo action, then resets both to blank, so the next drawing's replay starts from an empty board instead of redrawing the old artwork and clearing it. Undoing that Clear restores the old artwork *and* its replay; redoing it resets again.

**Changing speed mid-replay** works immediately (from the next pixel), because playback is a `setTimeout` chain rather than a fixed `setInterval`. The delay is recomputed before every single pixel, reading the current speed each time:

```js
function scheduleNextReplayStep() {
  replay.timer = setTimeout(replayStep, REPLAY_BASE_DELAY / replay.speed);
}

function setReplaySpeed(speed) {
  replay.speed = speed; // speed buttons stay enabled during replay
  // ...update button states; the next scheduled step uses the new speed
}
```

So switching from 1× to 4× halfway through makes the remaining pixels appear four times faster; only the one already-scheduled pixel still waits out its old delay.

**Hitting Clear Board during a replay does nothing** — by design, in two layers. First, `updateUI()` disables the Clear button (along with tools, palette, Undo/Redo, Export and Demo) whenever `replay.active` is true, while deliberately leaving the speed buttons and Stop enabled. Second, `clearBoard()` itself guards against being triggered any other way (e.g. keyboard):

```js
function clearBoard() {
  if (replay.active) {
    setStatus("Stop the replay before clearing the board.");
    return;
  }
  // ...collect changes and commitAction("Clear board", changes)
}
```

The same guard pattern protects `undo()`, `redo()`, `resetReplayStart()` and `exportPNG()`. Once the replay finishes or is stopped, the controls unlock and Clear works normally — emptying the board, resetting the replay to a blank start, and remaining undoable (undo brings back both the artwork and its replay).

---

Built for Script Wars 2026 · Task 02 — PixelReplay · Pure Vanilla HTML / CSS / JS
