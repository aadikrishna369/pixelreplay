"use strict";

/* ============================================================
   PixelReplay — 16×16 pixel art studio (pure vanilla JS)

   Core data model
   ---------------
   board      : Array(256) of hex colours, or null for empty.
                index = row * 16 + column.
   undoStack  : one entry per committed action (a whole drag
                stroke, a fill, a clear…). Each entry is
                { label, changes: [{ index, prev, next }] }.
   redoStack  : actions removed by undo(), waiting to be redone.
                Cleared whenever a brand-new action is committed.
   replayLog  : a SEPARATE, flat list of single-pixel steps
                { index, color } in the exact order they were
                painted. The time-lapse reads from this log,
                not from undoStack, because undo entries group a
                whole stroke together while the replay animates
                pixel by pixel. undo()/redo() keep the log in
                sync by removing / re-adding that action's steps.
   replayBase : snapshot of the board that the replay starts
                from (blank at first). Clearing the board resets
                it to blank; "Reset replay start" sets it to the
                current artwork, so only later strokes replay.
   ============================================================ */

const GRID_SIZE = 16;
const CELL_COUNT = GRID_SIZE * GRID_SIZE;
const STORAGE_KEY = "pixel-replay-v1";
const REPLAY_BASE_DELAY = 95; // ms per pixel at 1× speed

const PALETTE = [
  ["#f5efe6", "Cream"],   ["#ffb347", "Ember"],
  ["#ff7a45", "Flame"],   ["#ff4d6d", "Coral pink"],
  ["#c9184a", "Crimson"], ["#9d4edd", "Violet"],
  ["#4361ee", "Royal blue"], ["#4cc9f0", "Sky"],
  ["#4fd1c5", "Teal"],    ["#80ed99", "Mint"],
  ["#b7e44c", "Lime"],    ["#ffd60a", "Yellow"],
  ["#f4a261", "Peach"],   ["#9c6644", "Brown"],
  ["#8d99ae", "Slate"],   ["#22223b", "Midnight"],
];

/* ---------- DOM references ---------- */
const gridEl = document.getElementById("grid");
const paletteEl = document.getElementById("palette");
const customColorEl = document.getElementById("customColor");
const customSwatchEl = document.getElementById("customSwatch");
const currentHexEl = document.getElementById("currentHex");
const statusEl = document.getElementById("status");
const saveStateEl = document.getElementById("saveState");
const pixelCountEl = document.getElementById("pixelCount");
const strokeCountEl = document.getElementById("strokeCount");
const undoBtn = document.getElementById("undoBtn");
const redoBtn = document.getElementById("redoBtn");
const replayBtn = document.getElementById("replayBtn");
const stopReplayBtn = document.getElementById("stopReplayBtn");
const resetReplayBtn = document.getElementById("resetReplayBtn");
const clearBtn = document.getElementById("clearBtn");
const exportBtn = document.getElementById("exportBtn");
const demoBtn = document.getElementById("demoBtn");
const replayBanner = document.getElementById("replayBanner");
const replayProgress = document.getElementById("replayProgress");
const progressTrack = document.getElementById("progressTrack");
const progressFill = document.getElementById("progressFill");
const progressLabel = document.getElementById("progressLabel");
const toolButtons = [...document.querySelectorAll(".tool-btn")];
const speedButtons = [...document.querySelectorAll(".speed-btn")];

/* ---------- State ---------- */
let board = new Array(CELL_COUNT).fill(null);
let undoStack = [];
let redoStack = [];
let replayLog = [];
let replayBase = new Array(CELL_COUNT).fill(null);

let currentTool = "brush"; // brush | eraser | fill | picker
let currentColor = "#ffb347";

let isPainting = false;
let activePointerId = null;
let currentStroke = new Map(); // index -> { index, prev, next }
let strokeTarget = null;       // colour being painted (null = erasing)
let lastPaintedIndex = null;
let focusIndex = 0;            // roving tabindex position for keyboard users

const replay = { active: false, index: 0, timer: null, speed: 1 };

const cells = [];   // the 256 cell <div>s, in index order
const swatches = []; // palette <button>s

/* ---------- Small helpers ---------- */
const rowOf = (index) => Math.floor(index / GRID_SIZE);
const colOf = (index) => index % GRID_SIZE;
const isValidColor = (value) =>
  value === null || (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value));

function setStatus(message) {
  statusEl.textContent = message;
}

/* ---------- Building the DOM ---------- */
function buildGrid() {
  // Cells are created once. All pointer listeners live on the parent
  // grid (event delegation) — never 256 individual listeners.
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < CELL_COUNT; index++) {
    const cell = document.createElement("div");
    cell.className = "cell" + ((rowOf(index) + colOf(index)) % 2 ? " is-alt" : "");
    cell.dataset.index = index;
    cell.setAttribute("role", "gridcell");
    cell.tabIndex = index === 0 ? 0 : -1;
    cells.push(cell);
    fragment.appendChild(cell);
  }
  gridEl.appendChild(fragment);
}

function buildPalette() {
  for (const [hex, name] of PALETTE) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "swatch";
    swatch.style.background = hex;
    swatch.dataset.color = hex;
    swatch.title = `${name} ${hex.toUpperCase()}`;
    swatch.setAttribute("aria-label", `Use colour ${name}, ${hex.toUpperCase()}`);
    swatch.setAttribute("aria-pressed", "false");
    swatch.addEventListener("click", () => {
      setColor(hex);
      if (currentTool === "eraser" || currentTool === "picker") setTool("brush");
    });
    swatches.push(swatch);
    paletteEl.appendChild(swatch);
  }
}

/* ---------- Rendering ---------- */
function renderCell(index, color = board[index], animate = false) {
  const cell = cells[index];
  cell.style.background = color === null ? "" : color;
  cell.setAttribute(
    "aria-label",
    `Row ${rowOf(index) + 1}, column ${colOf(index) + 1}, ${color === null ? "empty" : color}`
  );
  if (animate) {
    cell.classList.remove("just-painted");
    void cell.offsetWidth; // restart the CSS animation
    cell.classList.add("just-painted");
  }
}

function renderBoard() {
  for (let index = 0; index < CELL_COUNT; index++) renderCell(index);
}

/* ---------- Tool + colour selection ---------- */
function setTool(tool) {
  currentTool = tool;
  for (const btn of toolButtons) {
    const active = btn.dataset.tool === tool;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  }
  gridEl.style.cursor =
    tool === "fill" ? "cell" : tool === "picker" ? "copy" : "crosshair";
}

function setColor(hex) {
  currentColor = hex.toLowerCase();
  customColorEl.value = currentColor;
  customSwatchEl.style.background = currentColor;
  currentHexEl.textContent = currentColor.toUpperCase();
  for (const swatch of swatches) {
    const active = swatch.dataset.color === currentColor;
    swatch.classList.toggle("is-active", active);
    swatch.setAttribute("aria-pressed", String(active));
  }
}

/* ============================================================
   Painting — one drag = one undoable stroke
   ============================================================ */
function paintCellInStroke(index) {
  const existing = currentStroke.get(index);
  if (existing) {
    // The pointer crossed this cell again during the same drag.
    // Only `next` is refreshed; `prev` still holds the colour the
    // cell had BEFORE the stroke started, so undo restores it
    // correctly instead of the colour painted moments ago.
    existing.next = strokeTarget;
  } else {
    if (board[index] === strokeTarget) return; // nothing would change
    currentStroke.set(index, { index, prev: board[index], next: strokeTarget });
  }
  board[index] = strokeTarget;
  renderCell(index, strokeTarget, true);
}

// Paint every cell on the line between two cells (Bresenham), so a
// fast drag cannot skip cells between two pointermove events.
function paintLineTo(index) {
  if (lastPaintedIndex === null) {
    paintCellInStroke(index);
  } else {
    let x0 = colOf(lastPaintedIndex), y0 = rowOf(lastPaintedIndex);
    const x1 = colOf(index), y1 = rowOf(index);
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      paintCellInStroke(y0 * GRID_SIZE + x0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
    }
  }
  lastPaintedIndex = index;
}

function beginStroke(index, targetColor) {
  isPainting = true;
  strokeTarget = targetColor;
  currentStroke = new Map();
  lastPaintedIndex = null;
  paintLineTo(index);
}

function endStroke() {
  if (!isPainting) return;
  isPainting = false;
  activePointerId = null;
  lastPaintedIndex = null;
  const changes = [...currentStroke.values()].filter((c) => c.prev !== c.next);
  currentStroke = new Map();
  if (changes.length) {
    commitAction(strokeTarget === null ? "Erase stroke" : "Paint stroke", changes);
  }
}

/* ============================================================
   History — commit / undo / redo
   ============================================================ */
function commitAction(label, changes) {
  if (!changes.length) return false;
  for (const change of changes) {
    board[change.index] = change.next;
    renderCell(change.index);
  }
  undoStack.push({ label, changes });
  redoStack = []; // a new edit kills the redo branch
  // Record the same action in the replay log, flattened to
  // single-pixel steps in the order they happened.
  for (const change of changes) {
    replayLog.push({ index: change.index, color: change.next });
  }
  saveState();
  updateUI();
  return true;
}

function undo() {
  if (replay.active || !undoStack.length) return;
  const action = undoStack.pop();
  for (let i = action.changes.length - 1; i >= 0; i--) {
    const change = action.changes[i];
    board[change.index] = change.prev;
    renderCell(change.index);
  }
  redoStack.push(action);
  if (action.resetReplay) {
    // Undoing a Clear also brings back the replay it reset.
    replayBase = [...action.resetReplay.base];
    replayLog = action.resetReplay.log.map((step) => ({ ...step }));
  } else {
    // This action's steps are the last ones in the replay log,
    // so trimming them keeps the replay matching the board.
    replayLog.length -= action.changes.length;
  }
  saveState();
  updateUI();
  setStatus(`Undid: ${action.label.toLowerCase()}.`);
}

function redo() {
  if (replay.active || !redoStack.length) return;
  const action = redoStack.pop();
  for (const change of action.changes) {
    board[change.index] = change.next;
    renderCell(change.index);
  }
  if (action.resetReplay) {
    replayBase = new Array(CELL_COUNT).fill(null);
    replayLog = [];
  } else {
    for (const change of action.changes) {
      replayLog.push({ index: change.index, color: change.next });
    }
  }
  undoStack.push(action);
  saveState();
  updateUI();
  setStatus(`Redid: ${action.label.toLowerCase()}.`);
}

/* ============================================================
   Fill, picker, clear, demo
   ============================================================ */
function floodFill(startIndex) {
  const targetColor = currentColor;
  const startColor = board[startIndex];
  if (startColor === targetColor) {
    setStatus("That area is already this colour.");
    return;
  }
  // Breadth-first search over 4-connected neighbours. The order
  // cells are visited becomes the order they appear in the replay.
  const changes = [];
  const visited = new Set([startIndex]);
  const queue = [startIndex];
  while (queue.length) {
    const index = queue.shift();
    changes.push({ index, prev: startColor, next: targetColor });
    const row = rowOf(index), col = colOf(index);
    const neighbours = [];
    if (row > 0) neighbours.push(index - GRID_SIZE);
    if (row < GRID_SIZE - 1) neighbours.push(index + GRID_SIZE);
    if (col > 0) neighbours.push(index - 1);
    if (col < GRID_SIZE - 1) neighbours.push(index + 1);
    for (const next of neighbours) {
      if (!visited.has(next) && board[next] === startColor) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  commitAction("Fill", changes);
  setStatus(`Filled ${changes.length} pixel${changes.length === 1 ? "" : "s"}.`);
}

function pickColor(index) {
  const color = board[index];
  if (color === null) {
    setStatus("That pixel is empty — pick a coloured one.");
    return;
  }
  setColor(color);
  setTool("brush");
  setStatus(`Picked ${color.toUpperCase()}. Brush is ready.`);
}

function clearBoard() {
  if (replay.active) {
    setStatus("Stop the replay before clearing the board.");
    return;
  }
  const changes = [];
  for (let index = 0; index < CELL_COUNT; index++) {
    if (board[index] !== null) {
      changes.push({ index, prev: board[index], next: null });
    }
  }
  if (!changes.length) return;
  // Clearing starts a fresh drawing, so it also resets the replay:
  // the next replay begins from this blank board instead of
  // redrawing the old artwork and then clearing it. The previous
  // replay is stored on the action, so undoing the Clear restores
  // the old artwork AND its replay.
  const action = {
    label: "Clear board",
    changes,
    resetReplay: {
      base: [...replayBase],
      log: replayLog.map((step) => ({ ...step })),
    },
  };
  for (const change of changes) {
    board[change.index] = null;
    renderCell(change.index);
  }
  undoStack.push(action);
  redoStack = [];
  replayBase = new Array(CELL_COUNT).fill(null);
  replayLog = [];
  saveState();
  updateUI();
  setStatus("Board cleared and replay reset. Ctrl+Z brings both back.");
}

const DEMO_ART = [
  "................",
  "..Y..........T..",
  "....RRR..RRR....",
  "...RWRRRRRRDR...",
  "..RRRRRRRRRRDR..",
  "..RRRRRRRRRRDR..",
  "...RRRRRRRRDR...",
  "....RRRRRRDR....",
  ".....RRRRDR.....",
  "......RRDR......",
  ".......RR.......",
  "................",
  ".T....Y....T....",
  "................",
  "..TTTTTTTTTTTT..",
  "................",
];
const DEMO_COLORS = {
  R: "#ff4d6d", D: "#c9184a", W: "#f5efe6",
  Y: "#ffd60a", T: "#4fd1c5",
};

function loadDemo() {
  if (replay.active) return;
  if (board.some((c) => c !== null) &&
      !window.confirm("Replace your current artwork with the demo? You can undo it afterwards.")) {
    return;
  }
  clearBoard(); // also resets the replay, so it only draws the demo
  // Commit row by row, so the replay draws the heart top-to-bottom
  // and undo removes it one row at a time.
  DEMO_ART.forEach((rowText, row) => {
    const changes = [];
    [...rowText].forEach((char, col) => {
      const color = DEMO_COLORS[char];
      if (color) {
        const index = row * GRID_SIZE + col;
        changes.push({ index, prev: board[index], next: color });
      }
    });
    if (changes.length) commitAction("Demo art", changes);
  });
  setStatus("Demo loaded — press “Replay my artwork” to watch it draw itself.");
}

/* ============================================================
   Time-lapse replay
   Reads from replayLog (flat pixel steps), never mutates `board`:
   it only repaints the DOM cells, so stopping or finishing simply
   re-renders the real board.
   ============================================================ */
function resetReplayStart() {
  if (replay.active || !replayLog.length) return;
  if (!window.confirm(
    "Make the current artwork the replay's starting frame?\n\n" +
    "Only strokes you draw after this will be replayed, and the " +
    "undo history will be cleared. Your artwork itself stays."
  )) return;
  replayBase = [...board];
  replayLog = [];
  undoStack = [];
  redoStack = [];
  saveState();
  updateUI();
  setStatus("Replay start reset — draw something, then replay just the new strokes.");
}

function startReplay() {
  if (replay.active || !replayLog.length) return;
  endStroke();
  replay.active = true;
  replay.index = 0;
  // Start from the replay's base frame (blank unless reset),
  // then animate only the strokes recorded after it.
  for (let index = 0; index < CELL_COUNT; index++) {
    renderCell(index, replayBase[index]);
  }
  updateReplayProgress();
  updateUI();
  setStatus(replayBase.some((c) => c !== null)
    ? "Replaying the strokes drawn since your reset point…"
    : "Replaying your artwork from a blank board…");
  scheduleNextReplayStep();
}

function scheduleNextReplayStep() {
  // A setTimeout chain (not setInterval): the delay is recomputed
  // before every pixel, so changing speed mid-replay takes effect
  // from the very next pixel.
  replay.timer = setTimeout(replayStep, REPLAY_BASE_DELAY / replay.speed);
}

function replayStep() {
  if (!replay.active) return;
  const step = replayLog[replay.index];
  renderCell(step.index, step.color, true);
  replay.index++;
  updateReplayProgress();
  if (replay.index >= replayLog.length) {
    stopReplay(true);
  } else {
    scheduleNextReplayStep();
  }
}

function stopReplay(finished = false) {
  clearTimeout(replay.timer);
  replay.timer = null;
  replay.active = false;
  renderBoard(); // restore the real artwork exactly as it was
  updateUI();
  setStatus(finished
    ? "Replay finished — that's your artwork, stroke by stroke."
    : "Replay stopped. Your artwork is untouched.");
}

function updateReplayProgress() {
  const total = replayLog.length;
  const percent = total ? Math.round((replay.index / total) * 100) : 0;
  progressFill.style.width = percent + "%";
  progressTrack.setAttribute("aria-valuenow", String(percent));
  progressLabel.textContent = `${replay.index} / ${total}`;
}

function setReplaySpeed(speed) {
  replay.speed = speed;
  for (const btn of speedButtons) {
    const active = Number(btn.dataset.speed) === speed;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  }
  if (replay.active) setStatus(`Replay speed ${speed}× — applies from the next pixel.`);
}

/* ============================================================
   Export PNG (canvas is used ONLY to write the file; the editor
   itself is 100% DOM grid)
   ============================================================ */
function exportPNG() {
  if (replay.active) return;
  const scale = 32; // 16 × 32 = a crisp 512×512 PNG
  const canvas = document.createElement("canvas");
  canvas.width = GRID_SIZE * scale;
  canvas.height = GRID_SIZE * scale;
  const ctx = canvas.getContext("2d");
  for (let index = 0; index < CELL_COUNT; index++) {
    if (board[index] === null) continue; // stays transparent
    ctx.fillStyle = board[index];
    ctx.fillRect(colOf(index) * scale, rowOf(index) * scale, scale, scale);
  }
  canvas.toBlob((blob) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "pixel-replay.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("Exported pixel-replay.png (512×512, transparent background).");
  }, "image/png");
}

/* ============================================================
   Persistence — board + full history in localStorage
   ============================================================ */
function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      board, undoStack, redoStack, replayLog, replayBase, currentColor, currentTool,
    }));
    saveStateEl.classList.add("is-saving");
    setTimeout(() => saveStateEl.classList.remove("is-saving"), 350);
  } catch (error) {
    // Storage full or blocked (private mode): the app keeps working,
    // it just will not survive a refresh.
    setStatus("Heads up: this browser blocked local saving.");
  }
}

function isValidBoard(value) {
  return Array.isArray(value) && value.length === CELL_COUNT &&
    value.every(isValidColor);
}

function isValidLog(value) {
  return Array.isArray(value) && value.every((step) =>
    Number.isInteger(step.index) && step.index >= 0 && step.index < CELL_COUNT &&
    isValidColor(step.color));
}

function isValidAction(action) {
  return action && typeof action.label === "string" &&
    Array.isArray(action.changes) && action.changes.length > 0 &&
    action.changes.every((c) =>
      Number.isInteger(c.index) && c.index >= 0 && c.index < CELL_COUNT &&
      isValidColor(c.prev) && isValidColor(c.next)) &&
    (action.resetReplay === undefined ||
      (isValidBoard(action.resetReplay.base) && isValidLog(action.resetReplay.log)));
}

function loadState() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  } catch (error) {
    return; // corrupted JSON: start fresh rather than crash
  }
  if (!saved) return;

  if (Array.isArray(saved.board) && saved.board.length === CELL_COUNT &&
      saved.board.every(isValidColor)) {
    board = saved.board.map((c) => (c === null ? null : c.toLowerCase()));
  }
  if (Array.isArray(saved.undoStack) && saved.undoStack.every(isValidAction)) {
    undoStack = saved.undoStack;
  }
  if (Array.isArray(saved.redoStack) && saved.redoStack.every(isValidAction)) {
    redoStack = saved.redoStack;
  }
  if (isValidLog(saved.replayLog)) {
    replayLog = saved.replayLog;
  }
  if (isValidBoard(saved.replayBase)) {
    replayBase = saved.replayBase.map((c) => (c === null ? null : c.toLowerCase()));
  }
  // Safety net: replaying the undo stack's effect on the log
  // (a Clear resets it) must land on the saved log's length.
  let expectedSteps = 0;
  for (const action of undoStack) {
    expectedSteps = action.resetReplay ? 0 : expectedSteps + action.changes.length;
  }
  if (replayLog.length !== expectedSteps) {
    replayLog = [];
    for (const action of undoStack) {
      if (action.resetReplay) replayLog = [];
      else replayLog.push(...action.changes.map((c) => ({ index: c.index, color: c.next })));
    }
  }
  if (isValidColor(saved.currentColor) && saved.currentColor !== null) {
    currentColor = saved.currentColor.toLowerCase();
  }
  if (["brush", "eraser", "fill", "picker"].includes(saved.currentTool)) {
    currentTool = saved.currentTool;
  }
}

/* ---------- UI state ---------- */
function updateUI() {
  const locked = replay.active; // editing is disabled during replay
  undoBtn.disabled = locked || !undoStack.length;
  redoBtn.disabled = locked || !redoStack.length;
  clearBtn.disabled = locked || !board.some((c) => c !== null);
  replayBtn.disabled = locked || !replayLog.length;
  replayBtn.hidden = locked;
  stopReplayBtn.hidden = !locked;
  resetReplayBtn.disabled = locked || !replayLog.length;
  exportBtn.disabled = locked;
  demoBtn.disabled = locked;
  customColorEl.disabled = locked;
  for (const btn of toolButtons) btn.disabled = locked;
  for (const swatch of swatches) swatch.disabled = locked;
  // Speed buttons deliberately stay enabled during replay.
  gridEl.classList.toggle("is-replaying", locked);
  replayBanner.hidden = !locked;
  replayProgress.hidden = !locked;
  pixelCountEl.textContent = board.filter((c) => c !== null).length;
  strokeCountEl.textContent = undoStack.length;
}

/* ============================================================
   Pointer input — event delegation on the grid container
   ============================================================ */
function cellFromEvent(event) {
  const cell = event.target.closest(".cell");
  return cell ? Number(cell.dataset.index) : null;
}

function cellFromPoint(event) {
  // elementFromPoint (instead of event.target) because touch/pen
  // pointers are implicitly captured by the first cell touched,
  // which would make drag-painting stick to that one cell.
  const el = document.elementFromPoint(event.clientX, event.clientY);
  const cell = el && el.closest ? el.closest(".cell") : null;
  return cell ? Number(cell.dataset.index) : null;
}

function focusCell(index) {
  cells[focusIndex].tabIndex = -1;
  focusIndex = index;
  cells[focusIndex].tabIndex = 0;
}

gridEl.addEventListener("pointerdown", (event) => {
  if (replay.active) return;
  if (event.button !== 0 && event.button !== 2) return;
  const index = cellFromEvent(event);
  if (index === null) return;
  event.preventDefault(); // no text selection / image drag while painting
  focusCell(index);
  cells[index].focus({ preventScroll: true });

  if (event.button === 2) {
    activePointerId = event.pointerId;
    beginStroke(index, null); // right-click always erases
  } else if (currentTool === "brush") {
    activePointerId = event.pointerId;
    beginStroke(index, currentColor);
  } else if (currentTool === "eraser") {
    activePointerId = event.pointerId;
    beginStroke(index, null);
  } else if (currentTool === "fill") {
    floodFill(index);
  } else if (currentTool === "picker") {
    pickColor(index);
  }
});

gridEl.addEventListener("pointermove", (event) => {
  if (!isPainting || event.pointerId !== activePointerId) return;
  const index = cellFromPoint(event);
  if (index !== null && index !== lastPaintedIndex) paintLineTo(index);
});

// Listening on window (not the grid) means releasing the pointer
// outside the board still ends the stroke cleanly.
window.addEventListener("pointerup", (event) => {
  if (event.pointerId === activePointerId) endStroke();
});
window.addEventListener("pointercancel", (event) => {
  if (event.pointerId === activePointerId) endStroke();
});
gridEl.addEventListener("contextmenu", (event) => event.preventDefault());

/* ---------- Keyboard ---------- */
// Keep the roving-tabindex position in sync however focus arrived.
gridEl.addEventListener("focusin", (event) => {
  const index = cellFromEvent(event);
  if (index !== null) focusCell(index);
});

gridEl.addEventListener("keydown", (event) => {
  const row = rowOf(focusIndex), col = colOf(focusIndex);
  let next = null;
  if (event.key === "ArrowUp" && row > 0) next = focusIndex - GRID_SIZE;
  if (event.key === "ArrowDown" && row < GRID_SIZE - 1) next = focusIndex + GRID_SIZE;
  if (event.key === "ArrowLeft" && col > 0) next = focusIndex - 1;
  if (event.key === "ArrowRight" && col < GRID_SIZE - 1) next = focusIndex + 1;
  if (next !== null) {
    event.preventDefault();
    focusCell(next);
    cells[next].focus({ preventScroll: true });
    return;
  }
  if ((event.key === " " || event.key === "Enter") && !event.repeat && !replay.active) {
    event.preventDefault();
    if (currentTool === "fill") floodFill(focusIndex);
    else if (currentTool === "picker") pickColor(focusIndex);
    else {
      beginStroke(focusIndex, currentTool === "eraser" ? null : currentColor);
      endStroke();
    }
  }
});

window.addEventListener("keydown", (event) => {
  const modifier = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (modifier && key === "z" && !event.shiftKey) {
    event.preventDefault();
    undo();
  } else if (modifier && (key === "y" || (key === "z" && event.shiftKey))) {
    event.preventDefault();
    redo();
  } else if (!modifier && !event.altKey &&
             !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
    const toolForKey = { b: "brush", e: "eraser", f: "fill", i: "picker" }[key];
    if (toolForKey && !replay.active) setTool(toolForKey);
  }
});

/* ---------- Controls wiring ---------- */
for (const btn of toolButtons) {
  btn.addEventListener("click", () => setTool(btn.dataset.tool));
}
for (const btn of speedButtons) {
  btn.addEventListener("click", () => setReplaySpeed(Number(btn.dataset.speed)));
}
customColorEl.addEventListener("input", () => {
  setColor(customColorEl.value);
  if (currentTool === "eraser" || currentTool === "picker") setTool("brush");
});
customColorEl.addEventListener("change", saveState);
undoBtn.addEventListener("click", undo);
redoBtn.addEventListener("click", redo);
replayBtn.addEventListener("click", startReplay);
stopReplayBtn.addEventListener("click", () => stopReplay(false));
resetReplayBtn.addEventListener("click", resetReplayStart);
clearBtn.addEventListener("click", clearBoard);
exportBtn.addEventListener("click", exportPNG);
demoBtn.addEventListener("click", loadDemo);

/* ---------- Init ---------- */
buildGrid();
buildPalette();
loadState();
setTool(currentTool);
setColor(currentColor);
renderBoard();
updateUI();
if (board.some((c) => c !== null)) {
  setStatus("Welcome back — your saved artwork and history were restored.");
}
