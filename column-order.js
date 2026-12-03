(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.HireLevelColumnOrder = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MIME_TYPE = "application/x-hirelevel-column";
  const DEFAULT_IDS = new Set(["saved", "applied", "received-answer", "interviewing", "offer", "rejected"]);
  const bindings = new WeakMap();
  const isCustomColumn = (column) => Boolean(column && typeof column.id === "string" && column.id && !DEFAULT_IDS.has(column.id));

  // Move one custom column immediately before beforeId, or to the end for null.
  // Preserve every column object and return the original array for a no-op.
  function reorderColumns(columns, sourceId, beforeId = null) {
    if (!Array.isArray(columns)) return columns;
    const source = columns.find((column) => column.id === sourceId);
    if (!isCustomColumn(source) || sourceId === beforeId) return columns;
    if (beforeId !== null && !columns.some((column) => column.id === beforeId)) return columns;
    const next = columns.filter((column) => column !== source);
    const targetIndex = beforeId === null ? next.length : next.findIndex((column) => column.id === beforeId);
    next.splice(targetIndex, 0, source);
    return next.every((column, index) => column === columns[index]) ? columns : next;
  }

  function shiftColumn(columns, sourceId, offset) {
    if (!Array.isArray(columns) || !Number.isInteger(offset) || !offset) return columns;
    const index = columns.findIndex((column) => column.id === sourceId);
    if (index < 0 || !isCustomColumn(columns[index])) return columns;
    const destination = Math.max(0, Math.min(columns.length - 1, index + offset));
    const others = columns.filter((_, position) => position !== index);
    return reorderColumns(columns, sourceId, others[destination]?.id ?? null);
  }

  function columnElements(boardElement) {
    return Array.from(boardElement.children).filter((element) => element.classList.contains("column"));
  }

  function refresh(boardElement, columns) {
    const active = bindings.get(boardElement);
    if (active) active.cancel();
    const byId = new Map((columns || []).map((column) => [column.id, column]));
    columnElements(boardElement).forEach((element) => {
      const column = byId.get(element.dataset.columnId);
      const handle = element.querySelector(".column-reorder-handle");
      if (!handle) return;
      handle.hidden = !isCustomColumn(column);
      handle.draggable = !handle.hidden;
      handle.setAttribute("aria-label", `Move ${column?.name || "custom"} column`);
      handle.setAttribute("aria-describedby", "columnReorderHelp");
      handle.setAttribute("aria-keyshortcuts", "Alt+ArrowLeft Alt+ArrowRight");
    });
  }

  function bind(boardElement, { getBoard, onReorder, stopJobDrag = () => {} }) {
    bindings.get(boardElement)?.destroy();
    const doc = boardElement.ownerDocument;
    const win = doc.defaultView;
    let drag = null;
    let frame = 0;
    let lastFrame = 0;
    let velocity = 0;

    const announce = (message) => {
      const status = doc.getElementById("columnReorderStatus");
      if (status) status.textContent = message;
    };
    const clearIndicators = () => {
      columnElements(boardElement).forEach((element) => element.classList.remove("column-insert-before", "column-insert-after", "column-reordering"));
      boardElement.classList.remove("reordering-columns");
    };
    const stopScroll = () => {
      if (frame) win.cancelAnimationFrame(frame);
      frame = 0;
      lastFrame = 0;
      velocity = 0;
    };
    const cancel = () => {
      drag = null;
      stopScroll();
      clearIndicators();
    };
    const isCurrent = () => drag && getBoard()?.id === drag.boardId && getBoard().columns.some((column) => column.id === drag.sourceId);
    const isColumnTransfer = (event) => Boolean(drag || Array.from(event.dataTransfer?.types || []).includes(MIME_TYPE));
    const blockJobDrop = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const targetAt = (clientX) => columnElements(boardElement)
      .filter((element) => element.dataset.columnId !== drag?.sourceId)
      .find((element) => {
        const rect = element.getBoundingClientRect();
        return clientX < rect.left + rect.width / 2;
      })?.dataset.columnId ?? null;
    const showTarget = () => {
      if (!isCurrent()) return cancel();
      const elements = columnElements(boardElement);
      elements.forEach((element) => element.classList.remove("column-insert-before", "column-insert-after"));
      drag.beforeId = targetAt(drag.clientX);
      const columns = getBoard().columns;
      if (reorderColumns(columns, drag.sourceId, drag.beforeId) === columns) return;
      const remaining = elements.filter((element) => element.dataset.columnId !== drag.sourceId);
      const target = remaining.find((element) => element.dataset.columnId === drag.beforeId) || remaining.at(-1);
      target?.classList.add(drag.beforeId === null ? "column-insert-after" : "column-insert-before");
    };
    const scrollFrame = (timestamp) => {
      frame = 0;
      if (!isCurrent() || !velocity) return stopScroll();
      const previous = boardElement.scrollLeft;
      const elapsed = lastFrame ? Math.min(40, timestamp - lastFrame) : 16;
      lastFrame = timestamp;
      boardElement.scrollLeft += velocity * elapsed / 16;
      showTarget();
      if (boardElement.scrollLeft === previous) return stopScroll();
      frame = win.requestAnimationFrame(scrollFrame);
    };
    const trackPointer = (event) => {
      if (!isCurrent()) return cancel();
      drag.clientX = event.clientX;
      const rect = boardElement.getBoundingClientRect();
      const inside = event.clientY >= rect.top && event.clientY <= rect.bottom && event.clientX >= rect.left && event.clientX <= rect.right;
      const edge = Math.min(90, rect.width / 4);
      velocity = !inside ? 0 : event.clientX < rect.left + edge
        ? -Math.ceil(20 * (1 - (event.clientX - rect.left) / edge))
        : event.clientX > rect.right - edge ? Math.ceil(20 * (1 - (rect.right - event.clientX) / edge)) : 0;
      if (!velocity) stopScroll();
      else if (!frame) frame = win.requestAnimationFrame(scrollFrame);
    };
    const finishMove = (columns, sourceId) => {
      const previous = getBoard().columns;
      if (columns === previous) return;
      const column = columns.find((item) => item.id === sourceId);
      onReorder(columns);
      const element = columnElements(boardElement).find((item) => item.dataset.columnId === sourceId);
      element?.querySelector(".column-reorder-handle")?.focus({ preventScroll: true });
      element?.scrollIntoView({ block: "nearest", inline: "nearest" });
      announce(`${column.name} moved to column ${columns.indexOf(column) + 1} of ${columns.length}. Its jobs moved with it.`);
    };
    const onStart = (event) => {
      const handle = event.target.closest?.(".column-reorder-handle");
      if (!handle || handle.hidden || !boardElement.contains(handle)) return;
      const sourceElement = handle.closest(".column");
      const activeBoard = getBoard();
      const source = activeBoard.columns.find((column) => column.id === sourceElement?.dataset.columnId);
      if (!isCustomColumn(source) || !event.dataTransfer) {
        event.preventDefault();
        return;
      }
      event.stopImmediatePropagation();
      cancel();
      stopJobDrag();
      drag = { boardId: activeBoard.id, sourceId: source.id, clientX: event.clientX, beforeId: source.id };
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(MIME_TYPE, JSON.stringify({ boardId: activeBoard.id, columnId: source.id }));
      const header = sourceElement.querySelector(".column-header");
      if (header && event.dataTransfer.setDragImage) event.dataTransfer.setDragImage(header, 24, 20);
      sourceElement.classList.add("column-reordering");
      boardElement.classList.add("reordering-columns");
      announce(`Moving ${source.name}. Drop between columns, or press Escape to cancel.`);
    };
    const onOver = (event) => {
      if (!isColumnTransfer(event)) return;
      blockJobDrop(event);
      if (!isCurrent()) {
        if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
        return cancel();
      }
      event.dataTransfer.dropEffect = "move";
      trackPointer(event);
      showTarget();
    };
    const onEnter = (event) => { if (isColumnTransfer(event)) blockJobDrop(event); };
    const onLeave = (event) => {
      if (!drag) return;
      event.stopImmediatePropagation();
      if (event.relatedTarget && boardElement.contains(event.relatedTarget)) return;
      stopScroll();
      columnElements(boardElement).forEach((element) => element.classList.remove("column-insert-before", "column-insert-after"));
    };
    const onDrop = (event) => {
      if (!isColumnTransfer(event)) return;
      blockJobDrop(event);
      if (!isCurrent()) return cancel();
      let payload;
      try { payload = JSON.parse(event.dataTransfer.getData(MIME_TYPE)); } catch { return cancel(); }
      if (payload?.boardId !== drag.boardId || payload?.columnId !== drag.sourceId) return cancel();
      const sourceId = drag.sourceId;
      const previous = getBoard().columns;
      const next = reorderColumns(previous, sourceId, targetAt(event.clientX));
      cancel();
      if (next === previous) announce(`${previous.find((column) => column.id === sourceId).name} stayed in the same position.`);
      else finishMove(next, sourceId);
    };
    const onKey = (event) => {
      if (drag && event.key === "Escape") {
        event.preventDefault();
        cancel();
        announce("Column move cancelled.");
        return;
      }
      const handle = event.target.closest?.(".column-reorder-handle");
      if (!handle || handle.hidden || !event.altKey || event.ctrlKey || event.metaKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      const sourceId = handle.closest(".column")?.dataset.columnId;
      const columns = getBoard().columns;
      if (!isCustomColumn(columns.find((column) => column.id === sourceId))) return;
      event.preventDefault();
      event.stopPropagation();
      stopJobDrag();
      const next = shiftColumn(columns, sourceId, event.key === "ArrowLeft" ? -1 : 1);
      if (next === columns) announce(`${columns.find((column) => column.id === sourceId).name} is already the ${event.key === "ArrowLeft" ? "first" : "last"} column.`);
      else finishMove(next, sourceId);
    };
    const onDocumentOver = (event) => { if (drag) trackPointer(event); };
    const onEnd = () => {
      if (drag) announce("Column move cancelled.");
      cancel();
    };
    const onDocumentDrop = (event) => { if (drag && !boardElement.contains(event.target)) onEnd(); };
    const listeners = [
      [boardElement, "dragstart", onStart], [boardElement, "dragover", onOver],
      [boardElement, "dragenter", onEnter], [boardElement, "dragleave", onLeave],
      [boardElement, "drop", onDrop], [boardElement, "keydown", onKey],
      [doc, "dragover", onDocumentOver], [doc, "drop", onDocumentDrop],
      [doc, "dragend", onEnd], [win, "blur", onEnd],
    ];
    listeners.forEach(([target, type, listener]) => target.addEventListener(type, listener, true));
    const controller = {
      cancel,
      destroy() {
        cancel();
        listeners.forEach(([target, type, listener]) => target.removeEventListener(type, listener, true));
        bindings.delete(boardElement);
      },
    };
    bindings.set(boardElement, controller);
    refresh(boardElement, getBoard().columns);
    return controller;
  }

  return { MIME_TYPE, isCustomColumn, reorderColumns, shiftColumn, bind, refresh };
});
