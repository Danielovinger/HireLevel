const test = require("node:test");
const assert = require("node:assert/strict");
const { MIME_TYPE, isCustomColumn, reorderColumns, shiftColumn, bind, refresh } = require("../column-order.js");

const columns = () => ["saved", "custom-a", "applied", "received-answer", "interviewing", "custom-b", "offer", "rejected"].map((id) => ({ id, name: id }));
const ids = (items) => items.map((item) => item.id);

test("custom columns move anywhere while default order and column objects stay intact", () => {
  const initial = Object.freeze(columns().map(Object.freeze));
  const first = reorderColumns(initial, "custom-b", "saved");
  assert.deepEqual(ids(first), ["custom-b", "saved", "custom-a", "applied", "received-answer", "interviewing", "offer", "rejected"]);
  const last = reorderColumns(first, "custom-a");
  assert.equal(last.at(-1), initial[1]);
  assert.deepEqual(ids(last.filter((column) => !isCustomColumn(column))), ["saved", "applied", "received-answer", "interviewing", "offer", "rejected"]);
  initial.forEach((column) => assert.equal(last.find((item) => item.id === column.id), column));
  assert.deepEqual(ids(initial), ids(columns()));
});

test("default columns, missing targets, and unchanged positions are no-ops", () => {
  const initial = columns();
  for (const source of initial.filter((column) => !isCustomColumn(column))) {
    assert.equal(reorderColumns(initial, source.id, "custom-b"), initial);
    assert.equal(shiftColumn(initial, source.id, 1), initial);
  }
  assert.equal(reorderColumns(initial, "absent", "saved"), initial);
  assert.equal(reorderColumns(initial, "custom-a", "absent"), initial);
  assert.equal(reorderColumns(initial, "custom-a", "custom-a"), initial);
  assert.equal(reorderColumns(initial, "custom-a", "applied"), initial);
  const atEnd = reorderColumns(initial, "custom-a");
  assert.equal(reorderColumns(atEnd, "custom-a"), atEnd);
});

test("keyboard moves cross defaults and stop at either board edge", () => {
  const first = shiftColumn(columns(), "custom-a", -1);
  assert.equal(first[0].id, "custom-a");
  assert.equal(shiftColumn(first, "custom-a", -1), first);
  assert.deepEqual(ids(shiftColumn(first, "custom-a", 1)), ids(columns()));
  const last = shiftColumn(first, "custom-a", 99);
  assert.equal(last.at(-1).id, "custom-a");
  assert.equal(shiftColumn(last, "custom-a", 1), last);
  assert.equal(shiftColumn(last, "custom-a", NaN), last);
});

test("reordering leaves job membership, timelines, and XP untouched through a save round trip", () => {
  const state = {
    id: "board-a", columns: columns(),
    jobs: [{ id: "job-a", status: "custom-a", timeline: [{ columnId: "custom-a", fromColumnId: "applied", at: "2026-12-01T12:00:00Z" }] }],
    xpEvents: [{ jobId: "job-a", columnId: "custom-a", xp: 5 }],
  };
  const records = JSON.stringify({ jobs: state.jobs, xpEvents: state.xpEvents });
  state.columns = reorderColumns(state.columns, "custom-a", "saved");
  const reloaded = JSON.parse(JSON.stringify(state));
  assert.equal(reloaded.columns[0].id, "custom-a");
  assert.equal(JSON.stringify({ jobs: reloaded.jobs, xpEvents: reloaded.xpEvents }), records);
});

class FixtureNode {
  constructor(classes = [], parent = null) {
    this.parent = parent;
    this.children = [];
    this.dataset = {};
    this.listeners = [];
    this.attributes = {};
    this.hidden = false;
    const values = new Set(classes);
    this.classList = { contains: (value) => values.has(value), add: (...items) => items.forEach((item) => values.add(item)), remove: (...items) => items.forEach((item) => values.delete(item)) };
    if (parent) parent.children.push(this);
  }
  addEventListener(type, fn, capture = false) { this.listeners.push({ type, fn, capture }); }
  removeEventListener(type, fn) { this.listeners = this.listeners.filter((item) => item.type !== type || item.fn !== fn); }
  contains(node) { for (let current = node; current; current = current.parent) if (current === this) return true; return false; }
  closest(selector) { for (let current = this; current; current = current.parent) if (current.classList.contains(selector.slice(1))) return current; return null; }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.classList.contains(selector.slice(1))) return child;
      const match = child.querySelector(selector);
      if (match) return match;
    }
    return null;
  }
  setAttribute(name, value) { this.attributes[name] = value; }
  focus() { this.focused = true; }
  scrollIntoView() { this.scrolledIntoView = true; }
}

function fixture() {
  const win = new FixtureNode();
  const frames = new Map();
  let nextFrame = 0;
  win.requestAnimationFrame = (fn) => { frames.set(++nextFrame, fn); return nextFrame; };
  win.cancelAnimationFrame = (id) => frames.delete(id);
  const doc = new FixtureNode([], win);
  doc.defaultView = win;
  const status = { textContent: "" };
  doc.getElementById = () => status;
  const element = new FixtureNode([], doc);
  element.ownerDocument = doc;
  element.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 400, width: 600 });
  let scroll = 0;
  Object.defineProperty(element, "scrollLeft", { get: () => scroll, set: (value) => { scroll = Math.max(0, Math.min(1800, value)); } });
  const state = { id: "board-a", columns: columns() };
  let changes = 0;
  let stoppedJobs = 0;
  const render = () => {
    element.children = [];
    state.columns.forEach((column, index) => {
      const node = new FixtureNode(["column"], element);
      node.dataset.columnId = column.id;
      node.getBoundingClientRect = () => ({ left: index * 300 - scroll, width: 300 });
      const header = new FixtureNode(["column-header"], node);
      new FixtureNode(["column-reorder-handle"], header);
      new FixtureNode(["cards"], node);
    });
    refresh(element, state.columns);
  };
  render();
  const controller = bind(element, {
    getBoard: () => state,
    onReorder: (next) => { state.columns = next; changes += 1; render(); },
    stopJobDrag: () => { stoppedJobs += 1; },
  });
  const column = (id) => element.children.find((node) => node.dataset.columnId === id);
  const handle = (id) => column(id).querySelector(".column-reorder-handle");
  const transfer = { types: [], data: {}, setData(type, value) { this.types.push(type); this.data[type] = value; }, getData(type) { return this.data[type] || ""; }, setDragImage() {} };
  return { win, doc, element, state, status, frames, controller, render, column, handle, transfer, changes: () => changes, stoppedJobs: () => stoppedJobs };
}

function dispatch(target, type, extra = {}) {
  const event = { target, type, clientX: 10, clientY: 80, ...extra,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped = true; },
    stopImmediatePropagation() { this.stopped = true; },
  };
  const path = [];
  for (let node = target; node; node = node.parent) path.push(node);
  for (const capture of [true, false]) {
    for (const node of capture ? [...path].reverse() : path) {
      for (const listener of node.listeners.filter((item) => item.type === type && item.capture === capture)) {
        listener.fn(event);
        if (event.stopped) return event;
      }
    }
  }
  return event;
}

test("only custom handles are exposed and keyboard reorder persists once and restores focus", () => {
  const f = fixture();
  assert.equal(f.handle("saved").hidden, true);
  assert.equal(f.handle("saved").draggable, false);
  assert.equal(f.handle("custom-a").hidden, false);
  const event = dispatch(f.handle("custom-a"), "keydown", { altKey: true, key: "ArrowLeft" });
  assert.equal(event.defaultPrevented, true);
  assert.equal(f.state.columns[0].id, "custom-a");
  assert.equal(f.changes(), 1);
  assert.equal(f.handle("custom-a").focused, true);
  assert.match(f.status.textContent, /column 1 of 8/);
  dispatch(f.handle("custom-a"), "keydown", { altKey: true, key: "ArrowLeft" });
  assert.equal(f.changes(), 1);
  assert.match(f.status.textContent, /already the first/);
});

test("column drag uses its own payload and cannot reach job-card drop handlers", () => {
  const f = fixture();
  const cards = f.column("saved").querySelector(".cards");
  let jobDrops = 0;
  cards.addEventListener("dragover", () => { jobDrops += 1; });
  cards.addEventListener("drop", () => { jobDrops += 1; });
  dispatch(f.handle("custom-a"), "dragstart", { dataTransfer: f.transfer });
  assert.equal(f.stoppedJobs(), 1);
  assert.deepEqual(f.transfer.types, [MIME_TYPE]);
  assert.equal(f.changes(), 0);
  dispatch(cards, "dragover", { dataTransfer: f.transfer });
  assert.equal(f.column("saved").classList.contains("column-insert-before"), true);
  dispatch(cards, "drop", { dataTransfer: f.transfer });
  assert.equal(f.state.columns[0].id, "custom-a");
  assert.equal(f.changes(), 1);
  assert.equal(jobDrops, 0);
  assert.equal(f.element.classList.contains("reordering-columns"), false);
});

test("ordinary job drags pass through unchanged and cannot reorder columns", () => {
  const f = fixture();
  const cards = f.column("saved").querySelector(".cards");
  let jobDrops = 0;
  cards.addEventListener("drop", () => { jobDrops += 1; });
  const event = dispatch(cards, "drop", { dataTransfer: f.transfer });
  assert.equal(event.defaultPrevented, undefined);
  assert.equal(jobDrops, 1);
  assert.equal(f.changes(), 0);
});

test("cancelled or mismatched drags never mutate columns and remove all indicators", () => {
  for (const reason of ["escape", "end", "outside", "board", "payload", "null-payload"]) {
    const f = fixture();
    dispatch(f.handle("custom-a"), "dragstart", { dataTransfer: f.transfer });
    dispatch(f.element, "dragover", { dataTransfer: f.transfer });
    if (reason === "escape") dispatch(f.handle("custom-a"), "keydown", { key: "Escape" });
    if (reason === "end") dispatch(f.handle("custom-a"), "dragend");
    if (reason === "outside") dispatch(f.doc, "drop", { dataTransfer: f.transfer });
    if (reason === "board") { f.state.id = "board-b"; dispatch(f.element, "drop", { dataTransfer: f.transfer }); }
    if (reason === "payload") { f.transfer.data[MIME_TYPE] = JSON.stringify({ boardId: "another", columnId: "custom-a" }); dispatch(f.element, "drop", { dataTransfer: f.transfer }); }
    if (reason === "null-payload") { f.transfer.data[MIME_TYPE] = "null"; dispatch(f.element, "drop", { dataTransfer: f.transfer }); }
    assert.equal(f.changes(), 0, reason);
    assert.equal(f.element.classList.contains("reordering-columns"), false, reason);
    assert.equal(f.column("saved").classList.contains("column-insert-before"), false, reason);
    assert.equal(f.frames.size, 0, reason);
  }
});

test("column drag scrolls horizontally near an edge and stops when cancelled", () => {
  const f = fixture();
  dispatch(f.handle("custom-a"), "dragstart", { dataTransfer: f.transfer });
  dispatch(f.element, "dragover", { dataTransfer: f.transfer, clientX: 590 });
  const [id, run] = [...f.frames][0];
  f.frames.delete(id);
  run(16);
  assert.ok(f.element.scrollLeft > 0);
  dispatch(f.handle("custom-a"), "dragend");
  assert.equal(f.frames.size, 0);
  assert.equal(f.changes(), 0);
});

test("rebinding and refresh cancel stale drag state without accumulating listeners", () => {
  const f = fixture();
  dispatch(f.handle("custom-a"), "dragstart", { dataTransfer: f.transfer });
  f.render();
  assert.equal(f.element.classList.contains("reordering-columns"), false);
  assert.equal(f.changes(), 0);
  f.controller.destroy();
  assert.equal(f.element.listeners.length, 0);
  assert.equal(f.doc.listeners.length, 0);
  assert.equal(f.win.listeners.length, 0);
});
