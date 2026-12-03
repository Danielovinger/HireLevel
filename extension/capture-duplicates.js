(function () {
  if (globalThis.HireLevelCaptureDuplicates) return;
  let confirmationOpen = false;

  function normalize(value) {
    return String(value || "").normalize("NFKC").toLowerCase()
      .replace(/[\u2018\u2019\u02bc]/g, "'")
      .replace(/[\u2010-\u2015-]/g, " ")
      .replace(/[,()]/g, " ")
      .replace(/(\p{L})\.(?=\s|$)/gu, "$1")
      .replace(/\s*([&+#/])\s*/g, "$1")
      .replace(/\s+/g, " ").trim();
  }

  function isSameRoleCompany(first, second) {
    const title = normalize(first?.title);
    const company = normalize(first?.company);
    return Boolean(title && company && title === normalize(second?.title) && company === normalize(second?.company));
  }

  function identity(job) {
    return String(job?.identity || (job?.source && job?.externalId ? `${job.source}:${job.externalId}` : job?.url) || "");
  }

  function matchesJob(first, second) {
    const listing = identity(first);
    return Boolean(listing && listing === identity(second)) || isSameRoleCompany(first, second);
  }

  function findMatches(job, boards = [], pendingJobs = [], selectedBoardId = "", activeBoardId = "") {
    const boardList = Array.isArray(boards) ? boards.filter(Boolean) : [];
    const matches = [];
    const importedCaptures = new Set();
    for (const board of boardList) {
      const summaries = Array.isArray(board.jobs) ? board.jobs.filter(Boolean) : [];
      for (const savedJob of summaries) {
        if (savedJob.captureId) importedCaptures.add(savedJob.captureId);
        if (!matchesJob(job, savedJob)) continue;
        matches.push({
          ...savedJob, boardId: board.id, boardName: board.name || "Untitled board",
          columnName: savedJob.columnName || savedJob.status || "Column not recorded", kind: "board",
        });
      }
      const listing = identity(job);
      if (listing && board.jobIdentities?.includes(listing) && !summaries.some((savedJob) => identity(savedJob) === listing)) {
        matches.push({
          id: `legacy-${board.id}-${listing}`, identity: listing, title: "Same listing", company: "",
          boardId: board.id, boardName: board.name || "Untitled board", kind: "legacy",
          applicationDateStatus: "unknown", columnName: "Details unavailable",
        });
      }
    }
    const seenPending = new Set();
    for (const pending of Array.isArray(pendingJobs) ? pendingJobs.filter(Boolean) : []) {
      if (pending.captureId && (pending.captureId === job.captureId || importedCaptures.has(pending.captureId) || seenPending.has(pending.captureId))) continue;
      if (pending.captureId) seenPending.add(pending.captureId);
      if (!matchesJob(job, pending)) continue;
      const board = boardList.find((candidate) => candidate.id === pending.boardId) ||
        boardList.find((candidate) => candidate.id === activeBoardId) || boardList[0];
      const boardId = board?.id || pending.boardId || activeBoardId || "";
      matches.push({
        ...pending, boardId, boardName: board?.name || pending.boardName || "Tracker's active board", kind: "pending",
        columnName: `Queued for import · ${pending.status === "saved" ? "Saved Jobs" : "Applied"}`,
        firstAppliedAt: pending.status === "saved" ? "" : pending.capturedAt || "",
        applicationDateStatus: pending.status === "saved" ? "not-applied" : pending.capturedAt ? "known" : "unknown",
      });
    }
    return matches.sort((first, second) => Number(second.boardId === selectedBoardId) - Number(first.boardId === selectedBoardId));
  }

  function applicationDateLabel(match) {
    if (match.applicationDateStatus === "not-applied") return "Not applied yet";
    const value = String(match.firstAppliedAt || "");
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    const date = dateOnly ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])) : new Date(value);
    const validDateOnly = !dateOnly || (date.getFullYear() === Number(dateOnly[1]) && date.getMonth() === Number(dateOnly[2]) - 1 && date.getDate() === Number(dateOnly[3]));
    if (match.applicationDateStatus !== "known" || !value || !Number.isFinite(date.getTime()) || !validDateOnly) return "Application date not recorded";
    return `${match.kind === "pending" ? "Applied capture" : "First applied"}: ${date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}`;
  }

  async function readSnapshot(job, options) {
    if (typeof chrome === "undefined" || !chrome.runtime?.id) throw new Error("Reload the extension and this page to check existing jobs.");
    const storage = await chrome.storage.local.get(null);
    const boards = Array.isArray(storage.hireLevelBoards) ? storage.hireLevelBoards : [];
    const pending = Object.entries(storage).filter(([key]) => key.startsWith("pendingHireLevelJob_")).map(([, value]) => value);
    if (Array.isArray(storage.pendingHireLevelJobs)) pending.push(...storage.pendingHireLevelJobs);
    const selectedBoardId = job.boardId || storage.hireLevelActiveBoardId || boards[0]?.id || "";
    const selectedBoard = boards.find((board) => board.id === selectedBoardId);
    if (job.boardId && boards.length && !selectedBoard) throw new Error("The selected board changed. Choose a board and try again.");
    return {
      matches: findMatches(job, boards, pending, selectedBoardId, storage.hireLevelActiveBoardId),
      boardName: selectedBoard?.name || options.selectedBoard?.name || job.boardName || "your tracker",
      theme: options.theme || storage.hireLevelTheme || {},
    };
  }

  function isCurrent(options) {
    return options.button?.isConnected !== false && (!options.isCurrent || options.isCurrent());
  }

  async function confirm(job, options = {}) {
    const cancelled = { confirmed: false, allowDuplicate: false, matchCount: 0 };
    if (confirmationOpen) return cancelled;
    confirmationOpen = true;
    try {
      const snapshot = await readSnapshot(job, options);
      if (!isCurrent(options)) return cancelled;
      if (!snapshot.matches.length) return { confirmed: true, allowDuplicate: false, matchCount: 0 };
      const confirmed = await showConfirmation(snapshot, options);
      return { confirmed: confirmed && isCurrent(options), allowDuplicate: confirmed && isCurrent(options), matchCount: snapshot.matches.length };
    } finally {
      confirmationOpen = false;
    }
  }

  function showConfirmation(snapshot, options) {
    return new Promise((resolve, reject) => {
      const host = document.createElement("div");
      host.id = "hirelevel-duplicate-confirmation";
      const shadow = host.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = `
        :host { all: initial; }
        * { box-sizing: border-box; }
        dialog { width: min(540px, calc(100vw - 32px)); max-height: calc(100dvh - 32px); margin: auto; padding: 24px; border: 1px solid #c8dfc2; border-radius: 20px; background: #fff; color: #1d2433; box-shadow: 0 24px 90px #0005; font: 400 14px/1.5 system-ui, sans-serif; overflow: auto; }
        dialog::backdrop { background: #0c172b99; backdrop-filter: blur(3px); }
        .eyebrow { margin: 0 0 8px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: .12em; }
        h2 { margin: 0 0 10px; font-size: 24px; line-height: 1.2; }
        p { margin: 0 0 16px; }
        ul { display: grid; gap: 10px; padding: 0; margin: 0 0 18px; list-style: none; }
        li { padding: 13px 14px; border: 1px solid #8885; border-radius: 12px; overflow-wrap: anywhere; }
        strong, .details { display: block; }
        .details { margin-top: 5px; font-size: 12px; opacity: .85; }
        .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; position: sticky; bottom: -24px; padding: 14px 0; background: inherit; }
        button { min-height: 44px; border: 1px solid #8888; border-radius: 10px; padding: 10px 16px; background: transparent; color: inherit; font: 700 14px system-ui, sans-serif; cursor: pointer; }
        button:focus-visible { outline: 3px solid #4b9bfa; outline-offset: 3px; }
        .yes { background: #176c42; border-color: transparent; color: white; }
        @media (max-width: 420px) { dialog { padding: 18px; } h2 { font-size: 21px; } .actions button { flex: 1; } }
      `;
      const dialog = document.createElement("dialog");
      dialog.setAttribute("aria-labelledby", "duplicate-heading");
      dialog.setAttribute("aria-describedby", "duplicate-explanation");
      dialog.style.backgroundColor = snapshot.theme.panel || "";
      dialog.style.color = snapshot.theme.ink || "";
      dialog.style.borderColor = snapshot.theme.line || "";
      const eyebrow = document.createElement("p");
      eyebrow.className = "eyebrow";
      eyebrow.textContent = "HireLevel · Quick double-check";
      const heading = document.createElement("h2");
      heading.id = "duplicate-heading";
      heading.textContent = "Already on your radar";
      const explanation = document.createElement("p");
      explanation.id = "duplicate-explanation";
      explanation.textContent = `Found ${snapshot.matches.length} matching ${snapshot.matches.length === 1 ? "job" : "jobs"}. Add another to ${snapshot.boardName}?`;
      const list = document.createElement("ul");
      for (const match of snapshot.matches) {
        const item = document.createElement("li");
        const title = document.createElement("strong");
        title.textContent = match.title || "Untitled job";
        const company = document.createElement("span");
        company.textContent = match.company || "Listing details not synced";
        const place = document.createElement("span");
        place.className = "details";
        place.textContent = `${match.boardName} · ${match.columnName}`;
        const applied = document.createElement("span");
        applied.className = "details";
        applied.textContent = applicationDateLabel(match);
        item.append(title, company, place, applied);
        if (match.kind === "legacy") {
          const help = document.createElement("span");
          help.className = "details";
          help.textContent = "Reopen HireLevel to sync the current column and application date.";
          item.append(help);
        }
        list.append(item);
      }
      const actions = document.createElement("div");
      actions.className = "actions";
      const no = document.createElement("button");
      no.type = "button";
      no.textContent = "No, cancel";
      no.autofocus = true;
      const yes = document.createElement("button");
      yes.type = "button";
      yes.className = "yes";
      yes.textContent = "Yes, add another";
      yes.style.backgroundColor = snapshot.theme.accentDark || "";
      actions.append(no, yes);
      dialog.append(eyebrow, heading, explanation, list, actions);
      shadow.append(style, dialog);
      let finished = false;
      let timer;
      const finish = (accepted) => {
        if (finished) return;
        finished = true;
        window.clearInterval(timer);
        host.remove();
        if (options.button?.isConnected) options.button.focus();
        resolve(Boolean(accepted));
      };
      no.addEventListener("click", () => finish(false));
      yes.addEventListener("click", () => finish(isCurrent(options)));
      dialog.addEventListener("cancel", (event) => { event.preventDefault(); finish(false); });
      dialog.addEventListener("close", () => finish(false));
      try {
        document.body.append(host);
        dialog.showModal();
        no.focus();
        timer = window.setInterval(() => { if (!host.isConnected || !isCurrent(options)) finish(false); }, 200);
      } catch (error) {
        host.remove();
        reject(error);
      }
    });
  }

  globalThis.HireLevelCaptureDuplicates = Object.freeze({ confirm });
})();
