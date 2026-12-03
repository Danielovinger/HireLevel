(function () {
  const wrapperId = "hirelevel-capture-wrapper";
  const buttonId = "hirelevel-capture";
  const selectId = "hirelevel-board-select";
  const statusSelectId = "hirelevel-status-select";
  const noteInputId = "hirelevel-note-input";
  let selectedBoardMemory = "";
  let selectedStatusMemory = "applied";
  let noteMemory = "";
  let latestCaptureId = "";
  let lastSelectedCard = null;

  init();

  async function init() {
    document.addEventListener("click", rememberSelectedJobCard, true);
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
    await addCaptureControls();
    chrome.storage.onChanged.addListener(handleStorageChange);
    observePageChanges();
  }

  function handleRuntimeMessage(message, _sender, sendResponse) {
    if (message?.type !== "HIRELEVEL_SHOW_CAPTURE") return undefined;
    addCaptureControls().then(() => sendResponse({ ok: true }));
    return true;
  }

  async function addCaptureControls() {
    if (document.getElementById(buttonId)) return;
    if (!document.body) {
      window.setTimeout(addCaptureControls, 300);
      return;
    }

    const wrapper = document.createElement("div");
    wrapper.id = wrapperId;
    const position = await getPosition();
    const theme = await getTheme();
    wrapper.style.cssText = [
      "position:fixed",
      `left:${position.left}px`,
      `top:${position.top}px`,
      "z-index:2147483647",
      "display:grid",
      "gap:8px",
      "width:220px",
      "font:600 14px system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
    ].join(";");

    const handle = document.createElement("div");
    handle.textContent = "HireLevel";
    handle.title = "Drag to move";
    handle.style.cssText = [
      `border:1px solid ${theme.line}`,
      "border-radius:8px",
      `background:${theme.panel}`,
      `color:${theme.accentDark}`,
      "min-height:40px",
      "line-height:20px",
      "padding:9px 12px",
      `box-shadow:${theme.shadow}`,
      "cursor:move",
      "user-select:none",
      "text-align:center",
    ].join(";");
    handle.addEventListener("pointerdown", (event) => startDrag(event, wrapper));
    wrapper.appendChild(handle);

    const boards = await getBoards();
    if (boards.length > 1) {
      wrapper.appendChild(createFieldLabel("Select board", theme));
      const select = document.createElement("select");
      select.id = selectId;
      select.style.cssText = getSelectStyles(theme).join(";");
      boards.forEach((board) => {
        const option = document.createElement("option");
        option.value = board.id;
        option.textContent = board.name;
        select.appendChild(option);
      });
      if (boards.some((board) => board.id === selectedBoardMemory)) select.value = selectedBoardMemory;
      select.addEventListener("change", () => {
        selectedBoardMemory = select.value;
      });
      wrapper.appendChild(select);
    }

    wrapper.appendChild(createFieldLabel("Add to", theme));
    const statusSelect = document.createElement("select");
    statusSelect.id = statusSelectId;
    statusSelect.title = "Choose whether to save or apply";
    statusSelect.style.cssText = getSelectStyles(theme).join(";");
    [
      { value: "applied", label: "Applied" },
      { value: "saved", label: "Saved Jobs" },
    ].forEach((status) => {
      const option = document.createElement("option");
      option.value = status.value;
      option.textContent = status.label;
      statusSelect.appendChild(option);
    });
    statusSelect.value = selectedStatusMemory;
    statusSelect.addEventListener("change", () => {
      selectedStatusMemory = getSelectedInitialStatus();
    });
    wrapper.appendChild(statusSelect);

    wrapper.appendChild(createFieldLabel("Job note (optional)", theme));
    const noteInput = createNoteInput(theme);
    wrapper.appendChild(noteInput);

    const button = document.createElement("button");
    button.id = buttonId;
    button.type = "button";
    button.textContent = "Add to HireLevel";
    button.style.cssText = [
      `border:1px solid ${theme.accentDark}`,
      "border-radius:8px",
      `background:${theme.accent}`,
      "color:white",
      "width:220px",
      "min-height:44px",
      "line-height:20px",
      "padding:10px 14px",
      `box-shadow:${theme.shadow}`,
      "cursor:pointer",
    ].join(";");

    button.addEventListener("click", captureCurrentJob);
    wrapper.appendChild(button);
    document.body.appendChild(wrapper);
    keepWidgetInViewport(wrapper);
  }

  function observePageChanges() {
    let lastUrl = location.href;
    let restoreTimer = null;
    const observer = new MutationObserver(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        clearCaptureNote();
        document.getElementById(wrapperId)?.remove();
        addCaptureControls();
        return;
      }
      if (document.getElementById(buttonId)) return;
      window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(addCaptureControls, 300);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  async function captureCurrentJob() {
    const button = document.getElementById(buttonId);
    if (button?.dataset.busy === "true") return;
    if (button) button.dataset.busy = "true";
    const captureId = createCaptureId();
    const capturedPageUrl = location.href;
    latestCaptureId = captureId;
    let job;
    try {
      const boards = await getBoards();
      const selectedBoardId = document.getElementById(selectId)?.value || (boards.length === 1 ? boards[0].id : null);
      selectedBoardMemory = selectedBoardId || selectedBoardMemory;
      const selectedBoard = boards.find((board) => board.id === selectedBoardId);
      const isCurrentCapture = () => document.getElementById(buttonId) === button && location.href === capturedPageUrl &&
        (document.getElementById(selectId)?.value || (boards.length === 1 ? boards[0].id : null)) === selectedBoardId;
      const status = getSelectedInitialStatus();
      selectedStatusMemory = status;
      const notes = getCaptureNote();
      job = {
        ...scrapeLinkedInJob(), captureId, boardId: selectedBoardId,
        boardName: selectedBoard?.name || "", status, notes,
      };
      await writeDebugLog({ type: "capture-clicked", source: job.source, captureId, url: capturedPageUrl, job });
      if (!job.title || !job.company) {
        await writeDebugLog({ type: "capture-failed", source: job.source, reason: "missing-title-or-company",
          url: capturedPageUrl, job, candidates: collectDebugCandidates() });
        flash(button, "Could not read job", "#b42318");
        return;
      }
      if (!globalThis.HireLevelCaptureDuplicates?.confirm) throw new Error("Reload the extension and this page to check existing jobs.");
      const decision = await globalThis.HireLevelCaptureDuplicates.confirm(job, { selectedBoard, button, isCurrent: isCurrentCapture });
      if (!decision.confirmed || !isCurrentCapture()) {
        flash(button, "Capture cancelled", "#64748b");
        return;
      }
      if (decision.allowDuplicate) job.allowDuplicate = true;
      job.companyLogoDataUrl = await cacheCompanyLogo(job.companyLogoUrl);
      if (!isCurrentCapture()) return;
      const stored = await safeStorageSet({ [getPendingJobKey(captureId)]: job });
      if (!stored) throw new Error("Extension storage is unavailable. Reload the page after reloading the extension.");
      await writeDebugLog({ type: "capture-succeeded", source: job.source, captureId, url: capturedPageUrl, job });
      if (isCurrentCapture() && getCaptureNote() === notes) clearCaptureNote();
      flash(button, selectedBoard ? "Captured for " + selectedBoard.name : "Captured. Open tracker.", "#176c42");
    } catch (error) {
      await writeDebugLog({ type: "capture-failed", source: job?.source, captureId, url: capturedPageUrl,
        message: error?.message || String(error), job });
      flash(button, "Capture failed", "#b42318");
    } finally {
      if (button) button.dataset.busy = "false";
    }
  }

  async function getBoards() {
    const { hireLevelBoards = [] } = await safeStorageGet("hireLevelBoards");
    return Array.isArray(hireLevelBoards) ? hireLevelBoards : [];
  }

  async function getTheme() {
    const { hireLevelTheme } = await safeStorageGet("hireLevelTheme");
    return {
      panel: hireLevelTheme?.panel || "white",
      ink: hireLevelTheme?.ink || "#1d2433",
      line: hireLevelTheme?.line || "#c8dfc2",
      accent: hireLevelTheme?.accent || "#2f9b61",
      accentDark: hireLevelTheme?.accentDark || "#176c42",
      accentSoft: hireLevelTheme?.accentSoft || "#d8f1dd",
      shadow: hireLevelTheme?.shadow || "0 10px 28px rgba(0,0,0,.14)",
    };
  }

  function getSelectStyles(theme) {
    return [
      `border:1px solid ${theme.accentDark}`,
      "border-radius:8px",
      `background:${theme.panel}`,
      `color:${theme.ink}`,
      "width:220px",
      "max-width:220px",
      "height:44px",
      "min-height:44px",
      "line-height:20px",
      "padding:10px 12px",
      `box-shadow:${theme.shadow}`,
      "box-sizing:border-box",
      "font-size:14px",
    ];
  }

  function createFieldLabel(text, theme) {
    const label = document.createElement("div");
    label.textContent = text;
    label.style.cssText = [
      `color:${theme.accentDark}`,
      "font-size:12px",
      "font-weight:800",
      "line-height:14px",
      "margin:2px 0 -4px",
      "padding:0 2px",
      "letter-spacing:0",
    ].join(";");
    return label;
  }

  function createNoteInput(theme) {
    const input = document.createElement("textarea");
    input.id = noteInputId;
    input.value = noteMemory;
    input.placeholder = "Add context, referral details, or a reminder";
    input.maxLength = 2000;
    input.rows = 3;
    input.style.cssText = [
      `border:1px solid ${theme.accentDark}`,
      "border-radius:8px",
      `background:${theme.panel}`,
      `color:${theme.ink}`,
      "width:220px",
      "height:76px",
      "padding:10px 12px",
      "box-sizing:border-box",
      "font:400 13px/18px system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
      "resize:none",
    ].join(";");
    input.addEventListener("input", () => {
      noteMemory = input.value;
    });
    return input;
  }

  function getCaptureNote() {
    return String(document.getElementById(noteInputId)?.value ?? noteMemory).trim().slice(0, 2000);
  }

  function clearCaptureNote() {
    noteMemory = "";
    const input = document.getElementById(noteInputId);
    if (input) input.value = "";
  }

  function keepWidgetInViewport(wrapper) {
    window.requestAnimationFrame(() => {
      const rect = wrapper.getBoundingClientRect();
      wrapper.style.left = `${Math.max(12, Math.min(rect.left, window.innerWidth - wrapper.offsetWidth - 12))}px`;
      wrapper.style.top = `${Math.max(12, Math.min(rect.top, window.innerHeight - wrapper.offsetHeight - 12))}px`;
    });
  }

  function getSelectedInitialStatus() {
    const status = document.getElementById(statusSelectId)?.value;
    return status === "saved" ? "saved" : "applied";
  }

  async function getPosition() {
    const { hireLevelCapturePosition } = await safeStorageGet("hireLevelCapturePosition");
    if (hireLevelCapturePosition && Number.isFinite(hireLevelCapturePosition.left) && Number.isFinite(hireLevelCapturePosition.top)) {
      return {
        left: Math.max(12, Math.min(window.innerWidth - 240, hireLevelCapturePosition.left)),
        top: Math.max(12, Math.min(window.innerHeight - 90, hireLevelCapturePosition.top)),
      };
    }
    return { left: Math.max(12, window.innerWidth - 250), top: Math.max(12, window.innerHeight - 130) };
  }

  function startDrag(event, wrapper) {
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const rect = wrapper.getBoundingClientRect();
    const startLeft = rect.left;
    const startTop = rect.top;

    const move = (moveEvent) => {
      const left = Math.max(12, Math.min(window.innerWidth - wrapper.offsetWidth - 12, startLeft + moveEvent.clientX - startX));
      const top = Math.max(12, Math.min(window.innerHeight - wrapper.offsetHeight - 12, startTop + moveEvent.clientY - startY));
      wrapper.style.left = `${left}px`;
      wrapper.style.top = `${top}px`;
    };

    const stop = async () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", stop);
      const rect = wrapper.getBoundingClientRect();
      await safeStorageSet({ hireLevelCapturePosition: { left: rect.left, top: rect.top } });
    };

    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", stop);
  }

  function scrapeLinkedInJob() {
    const detailPane = getDetailPane();
    const selectedCard = getSelectedJobCard();
    const structuredJob = findStructuredJobPosting();
    const structuredCompany = cleanCompany(structuredJob?.hiringOrganization?.name || "");
    const companySelectorCandidate = headerTextsFromSelectors(detailPane, [
        ".job-details-jobs-unified-top-card__company-name a",
        ".job-details-jobs-unified-top-card__company-name",
        ".jobs-unified-top-card__company-name a",
        ".jobs-unified-top-card__company-name",
        ".job-details-jobs-unified-top-card__primary-description a",
        ".jobs-unified-top-card__primary-description a",
      ]).map(cleanCompany).find(isLikelyCompanyLine) || "";
    const companyFromPane =
      companySelectorCandidate ||
      (isLikelyCompanyLine(structuredCompany) ? structuredCompany : "") ||
      inferCompanyFromPane(detailPane);
    const company = inferCompanyFromCard(selectedCard) || companyFromPane;
    const title = firstLikelyJobTitle([
      inferTitleFromCard(selectedCard),
      ...headerTextsFromSelectors(detailPane, [
        "[data-testid*='job-title' i]",
        "[data-test*='job-title' i]",
        ".job-details-jobs-unified-top-card__job-title h1",
        ".job-details-jobs-unified-top-card__job-title",
        ".jobs-unified-top-card__job-title h1",
        ".jobs-unified-top-card__job-title",
        ".job-details-jobs-unified-top-card__job-title-link",
        ".job-details-jobs-unified-top-card__title",
        ".jobs-details-top-card__job-title",
      ]),
      structuredJob?.title,
      inferTitleFromPane(detailPane, company),
      inferTitleFromDocumentMetadata(),
    ]);
    const description = extractDescription(detailPane, structuredJob);
    const companyLogoUrl = inferCompanyLogoUrl(detailPane, selectedCard, company);
    return {
      title,
      company,
      description,
      companyLogoUrl,
      externalId: getCurrentLinkedInJobId(),
      url: location.href,
      capturedAt: new Date().toISOString(),
      source: "linkedin",
    };
  }

  function getSelectedJobCard() {
    const currentJobId = getCurrentLinkedInJobId();
    if (currentJobId) {
      const cardById = findJobCardById(currentJobId);
      if (cardById) return cardById;
    }

    const activeCard =
      document.querySelector(".jobs-search-results-list__list-item--active") ||
      document.querySelector(".job-card-container--clickable[aria-current='true']") ||
      document.querySelector(".job-card-container--clickable[aria-selected='true']") ||
      document.querySelector(".job-card-container--clickable.jobs-card-container--active");
    // A company may advertise several roles. Never pick a card just because its
    // company matches, or reuse the last clicked card after SPA/back navigation.
    if (isVisible(activeCard) && (!currentJobId || cardMatchesJobId(activeCard, currentJobId))) return activeCard;
    if (isVisible(lastSelectedCard) && (!currentJobId || cardMatchesJobId(lastSelectedCard, currentJobId))) return lastSelectedCard;
    return null;
  }

  function rememberSelectedJobCard(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest(`#${wrapperId}`)) return;
    const resultsRoot = target.closest(
      ".jobs-search-results-list, .scaffold-layout__list, [class*='jobs-search-results']"
    );
    if (!resultsRoot) return;
    const card = target.closest(
      ".jobs-search-results-list__list-item, .jobs-search-results__list-item, .job-card-container, [data-view-name='job-card'], [data-occludable-job-id], [data-job-id], li[role='listitem']"
    );
    if (!card || !isVisible(card)) return;
    const hasJobMarker = Boolean(
      card.matches("[data-occludable-job-id], [data-job-id], [data-view-name='job-card']") ||
        card.querySelector("a[href*='/jobs/view/'], a[href*='currentJobId='], [data-occludable-job-id], [data-job-id]")
    );
    if (hasJobMarker) {
      if (lastSelectedCard && card !== lastSelectedCard) clearCaptureNote();
      lastSelectedCard = card;
    }
  }

  function getDetailPane() {
    const knownPanes = Array.from(
      document.querySelectorAll(
        ".jobs-search__job-details, .jobs-search__job-details--container, .jobs-search__job-details--wrapper, .scaffold-layout__detail, .jobs-details, .job-view-layout"
      )
    ).filter(isVisible);
    const descriptionElement = getDescriptionElement();
    const paneWithDescription = knownPanes.find((pane) => descriptionElement && pane.contains(descriptionElement));
    if (paneWithDescription) return paneWithDescription;
    const paneWithJobHeader = knownPanes.find((pane) => inferTitleFromPane(pane));
    if (paneWithJobHeader) return paneWithJobHeader;
    if (knownPanes.length) return knownPanes[knownPanes.length - 1];

    let candidate = descriptionElement;
    let fallback = null;
    for (let depth = 0; candidate && depth < 10; depth += 1, candidate = candidate.parentElement) {
      if (inferTitleFromPane(candidate)) return candidate;
      fallback = candidate;
      if (candidate.matches?.("main")) break;
    }
    return fallback;
  }

  function getDescriptionElement() {
    const selectors = [
      ".jobs-description__content",
      ".jobs-box__html-content",
      "#job-details",
      ".jobs-description-content__text",
      "[data-testid*='job-description' i]",
      "[data-test*='job-description' i]",
      "[class*='jobs-description' i]",
      "[class*='job-description' i]",
    ];
    for (const selector of selectors) {
      const match = Array.from(document.querySelectorAll(selector)).find(
        (element) => isVisible(element) && cleanText(element.innerText || element.textContent || "").length >= 80
      );
      if (match) return match;
    }

    const aboutHeading = Array.from(document.querySelectorAll("h1, h2, h3, h4, [role='heading'], span")).find(
      (element) => isVisible(element) && cleanText(element.innerText || element.textContent || "").toLowerCase() === "about the job"
    );
    if (!aboutHeading) return null;
    let candidate = aboutHeading.closest("section") || aboutHeading.parentElement;
    for (let depth = 0; candidate && depth < 5; depth += 1, candidate = candidate.parentElement) {
      const textLength = cleanText(candidate.innerText || candidate.textContent || "").length;
      if (textLength >= 100 && textLength <= 50000) return candidate;
    }
    return aboutHeading.parentElement;
  }

  function findJobCardById(jobId) {
    const resultsRoots = Array.from(document.querySelectorAll(".jobs-search-results-list, .scaffold-layout__list"));
    const roots = resultsRoots.length ? resultsRoots : [document];
    const selectors = [
      `[data-occludable-job-id="${jobId}"]`,
      `[data-job-id="${jobId}"]`,
      `[data-entity-urn*="${jobId}"]`,
      `a[href*="/jobs/view/${jobId}"]`,
      `a[href*="currentJobId=${jobId}"]`,
    ];

    for (const root of roots) {
      for (const selector of selectors) {
        for (const match of root.querySelectorAll(selector)) {
          const card = findCardContainer(match);
          if (isVisible(card) && cardMatchesJobId(card, jobId)) return card;
        }
      }
    }
    return null;
  }

  function findCardContainer(element) {
    const knownCard = element.closest?.(
      ".jobs-search-results-list__list-item, .jobs-search-results__list-item, .job-card-container, [data-view-name='job-card'], [data-occludable-job-id], [data-job-id], li[role='listitem']"
    );
    if (knownCard) return knownCard;
    // Unknown card markup must still be inside the results list. A detail-pane
    // job link is not a result card and must not turn the whole panel into one.
    if (!element.closest?.(".jobs-search-results-list, .scaffold-layout__list")) return null;
    return element.closest("li") || element.closest("[role='listitem']");
  }

  function cardMatchesJobId(card, jobId) {
    if (!card || !jobId) return false;
    const markers = [card, ...card.querySelectorAll("[data-occludable-job-id], [data-job-id], [data-entity-urn], a[href]")];
    return markers.some((element) => {
      const explicitId = element.getAttribute("data-occludable-job-id") || element.getAttribute("data-job-id");
      if (explicitId) return explicitId === jobId;
      const urn = element.getAttribute("data-entity-urn") || "";
      if (/^urn:li:(?:fsd_)?jobPosting:\d+$/.test(urn)) return urn.split(":").pop() === jobId;
      return linkedInJobIdFromUrl(element.getAttribute("href")) === jobId;
    });
  }

  function headerTextsFromSelectors(pane, selectors) {
    if (!pane) return [];
    const description = getDescriptionElement();
    const cutoff = Array.from(description?.querySelectorAll("h1, h2, h3, h4, [role='heading'], span") || [])
      .find((element) => cleanText(element.innerText || element.textContent).toLowerCase() === "about the job") || description;
    return selectors.flatMap((selector) => Array.from(pane.querySelectorAll(selector)))
      .filter((element) => isVisible(element) && !element.closest(`#${wrapperId}`))
      .filter((element) => !cutoff || (!element.contains(cutoff) && Boolean(element.compareDocumentPosition(cutoff) & 4)))
      .map((element) => cleanText(element.innerText || element.textContent || ""));
  }

  function inferTitleFromPane(pane, company = "") {
    if (!pane) return "";
    const jobId = getCurrentLinkedInJobId();
    const linkSelectors = jobId ? [`a[href*='/jobs/view/${jobId}']`, `a[href*='currentJobId=${jobId}']`] : [];
    const jobLinks = linkSelectors.flatMap((selector) => Array.from(pane.querySelectorAll(selector)))
      .filter((element) => linkedInJobIdFromUrl(element.getAttribute("href")) === jobId);
    const linkTitles = jobLinks.filter(isVisible).map((element) => cleanText(element.innerText || element.textContent));
    const headingTitle = firstLikelyJobTitle([
      ...headerTextsFromSelectors(pane, ["[data-test-job-title]", "h1", "h2", "[role='heading']"]),
      ...linkTitles,
    ].filter((line) => isLikelyPaneTitleLine(line, company)));
    if (headingTitle) return headingTitle;

    // Some LinkedIn layouts render the role as plain text. Restrict this weak
    // fallback to the lines next to the known company, above About the job.
    const headerCompany = company || headerTextsFromSelectors(pane, ["a[href*='/company/']"]).map(cleanCompany).find(isLikelyCompanyLine);
    if (!headerCompany) return "";
    const allLines = getCleanLines(pane);
    const aboutIndex = allLines.findIndex((line) => line.toLowerCase() === "about the job");
    const lines = allLines.slice(0, aboutIndex < 0 ? 12 : Math.min(12, aboutIndex));
    const companyIndex = lines.findIndex((line) => normalizeMatchText(cleanCompany(line)) === normalizeMatchText(headerCompany));
    if (companyIndex < 0) return "";
    return firstLikelyJobTitle([...lines.slice(companyIndex + 1, companyIndex + 3), lines[companyIndex - 1]]
      .filter((line) => isLikelyPaneTitleLine(line, headerCompany)));
  }

  function inferCompanyFromPane(pane) {
    if (!pane) return "";
    const headerCompany = headerTextsFromSelectors(pane, ["a[href*='/company/']"]).map(cleanCompany).find(isLikelyCompanyLine);
    if (headerCompany) return headerCompany;
    const allLines = getCleanLines(pane);
    const aboutIndex = allLines.findIndex((line) => line.toLowerCase() === "about the job");
    const lines = allLines.slice(0, aboutIndex < 0 ? 8 : Math.min(8, aboutIndex));
    const title = inferTitleFromPane(pane);
    const titleIndex = lines.findIndex((line) => normalizeLinkedInJobTitle(line) === title);
    const adjacent = titleIndex >= 0 ? [...lines.slice(titleIndex + 1, titleIndex + 4), lines[titleIndex - 1]] : [];
    const nearbyCompany = adjacent.filter((line) => normalizeLinkedInJobTitle(line) !== title).map(cleanCompany).find(isLikelyCompanyLine);
    if (nearbyCompany) return nearbyCompany;
    return textsFromSelectorsIn(pane, ["a[href*='/company/']"]).map(cleanCompany).find(isLikelyCompanyLine) || "";
  }

  function inferTitleFromCard(card) {
    if (!card) return "";
    return firstLikelyJobTitle([
      card.querySelector(".job-card-list__title--link")?.innerText,
      card.querySelector(".job-card-list__title")?.innerText,
      card.querySelector("a[href*='/jobs/view/']")?.innerText,
      card.querySelector("a[href*='currentJobId=']")?.innerText,
    ]);
  }

  function inferTitleFromDocumentMetadata() {
    const metadataTitle = cleanText(
      document.querySelector("meta[property='og:title']")?.content ||
        document.querySelector("meta[name='twitter:title']")?.content ||
        ""
    );
    const pageTitle = cleanText(document.title || "").replace(/\s*\|\s*LinkedIn\s*$/i, "");
    return firstLikelyJobTitle([metadataTitle, pageTitle]);
  }

  function getCurrentLinkedInJobId() {
    return linkedInJobIdFromUrl(location.href);
  }

  function linkedInJobIdFromUrl(value) {
    if (!value) return "";
    let url;
    try { url = new URL(value, location.href); } catch { return ""; }
    if (!/(^|\.)linkedin\.com$/i.test(url.hostname)) return "";
    const queryId = url.searchParams.get("currentJobId");
    if (queryId && /^\d+$/.test(queryId)) return queryId;
    return url.pathname.match(/\/jobs\/view\/(\d+)(?:\/|$)/)?.[1] || "";
  }

  function firstLikelyJobTitle(candidates) {
    return candidates.map(normalizeLinkedInJobTitle).find(isLikelyJobTitle) || "";
  }

  function normalizeLinkedInJobTitle(title) {
    const cleaned = cleanText(title)
      .replace(/\s*\(verified job\)/gi, "")
      .replace(/\s+with verification$/i, "")
      .trim();
    const words = cleaned.split(" ").filter(Boolean);
    if (words.length > 1 && words.length % 2 === 0) {
      const midpoint = words.length / 2;
      const firstHalf = words.slice(0, midpoint).join(" ");
      const secondHalf = words.slice(midpoint).join(" ");
      if (firstHalf.toLowerCase() === secondHalf.toLowerCase()) return firstHalf;
    }
    return cleaned;
  }

  function isLikelyJobTitle(title) {
    const lower = cleanText(title).toLowerCase().replace(/[?!]+$/, "");
    if (!lower || lower.length > 180) return false;
    const blockedTitles = [
      "are these results helpful",
      "is this information helpful",
      "about the job",
      "similar jobs",
      "people you can reach out to",
      "meet the hiring team",
      "candidates who clicked apply",
      "did you finish applying",
      "take the next step in your job search",
      "application status",
      "application submitted",
      "premium",
      "how promoted jobs are ranked",
      "search all jobs",
      "save",
      "saved",
      "apply",
      "easy apply",
      "applied",
      "applied now",
      "about the company",
      "show match details",
      "job details",
      "job search results",
      "jobs",
      "linkedin",
    ];
    if (blockedTitles.includes(lower)) return false;
    if (/^(are|were) these (search )?results helpful\b/.test(lower)) return false;
    if (/^\d+\+?\s+results?$/.test(lower)) return false;
    if (/^\(?\d+\)?\s+search all jobs$/.test(lower)) return false;
    if (lower.startsWith("job match is ") || lower.startsWith("see how you compare") || lower.startsWith("take the next step")) return false;
    if (lower.startsWith("exclusive job seeker insights about ")) return false;
    if (isLinkedInPromotion(lower)) return false;
    if (lower.includes(" jobs in ") || lower.includes("job search")) return false;
    return true;
  }

  function isLinkedInPromotion(text) {
    const lower = cleanText(text).toLowerCase();
    return /^(?:unlock|see|view|explore) (?:hiring |job seeker |company )?insights\b/.test(lower) ||
      /^(?:get personalized tips|reactivate premium|upgrade to premium|try premium|applicant (?:seniority|education) level|exclusive job seeker insights)\b/.test(lower) ||
      /\b[\d.,]+\s*[km]?\+?\s+followers?\b/.test(lower);
  }

  function isLikelyPaneTitleLine(line, company = "") {
    const lower = cleanText(line).toLowerCase();
    if (!isLikelyJobTitle(line)) return false;
    if (company && normalizeMatchText(line) === normalizeMatchText(company)) return false;
    if (line.includes("\u00b7")) return false;
    if (lower.includes("applicant") || lower.includes("promoted by") || lower.includes("actively reviewing")) return false;
    if (/\b\d+\s+(day|week|month|year)s?\s+ago\b/.test(lower)) return false;
    if (["on-site", "hybrid", "remote", "full-time", "part-time", "contract", "practice for an interview"].includes(lower)) return false;
    if (isLikelyLocationOnly(line)) return false;
    return true;
  }

  function isLikelyLocationOnly(line) {
    if (!line.includes(",") || line.length > 70) return false;
    const lower = cleanText(line).toLowerCase();
    const roleWords = [
      "engineer",
      "developer",
      "manager",
      "specialist",
      "architect",
      "designer",
      "analyst",
      "consultant",
      "director",
      "lead",
      "support",
      "sales",
      "product",
      "data",
      "software",
    ];
    return !roleWords.some((word) => lower.includes(word));
  }

  function inferCompanyFromCard(card) {
    if (!card) return "";
    const company = textsFromSelectorsIn(card, [
      ".job-card-container__primary-description", ".job-card-container__company-name",
      ".artdeco-entity-lockup__subtitle", "[data-testid*='company-name' i]", "a[href*='/company/']",
    ]).map(cleanCompany).find(isLikelyCompanyLine);
    if (company) return company;
    const lines = getCleanLines(card);
    const title = inferTitleFromCard(card);
    const titleIndex = lines.findIndex((line) => normalizeLinkedInJobTitle(line) === title);
    if (titleIndex < 0) return "";
    return lines.slice(titleIndex + 1).filter((line) => normalizeLinkedInJobTitle(line) !== title).map(cleanCompany).find(isLikelyCompanyLine) || "";
  }

  function inferDescriptionFromPane(pane) {
    if (!pane) return "";
    const lines = getCleanLines(pane);
    const start = lines.findIndex((line) => line.toLowerCase() === "about the job");
    if (start === -1) return "";
    return cleanDescriptionLines(lines.slice(start + 1));
  }

  function extractDescription(detailPane, structuredJob) {
    const descriptionElement = getDescriptionElement();
    const elementDescription = cleanDescriptionLines(getCleanLines(descriptionElement));
    if (elementDescription) return elementDescription;

    const paneDescription = inferDescriptionFromPane(detailPane);
    if (paneDescription) return paneDescription;

    return cleanStructuredDescription(structuredJob?.description || "");
  }

  function cleanDescriptionLines(lines) {
    if (!lines.length) return "";
    const aboutIndex = lines.findIndex((line) => line.toLowerCase() === "about the job");
    const start = aboutIndex >= 0 ? aboutIndex + 1 : 0;
    const stopLabels = new Set([
      "people you can reach out to",
      "meet the hiring team",
      "similar jobs",
      "job seeker insights",
      "about the company",
    ]);
    const selected = [];
    for (const line of lines.slice(start)) {
      if (stopLabels.has(line.toLowerCase()) || /^(?:unlock hiring insights|exclusive job seeker insights)\b/i.test(line)) break;
      if (isLikelyDescriptionLine(line)) selected.push(line);
    }
    const description = selected.join("\n").trim();
    return description.length >= 40 ? description : "";
  }

  function cleanStructuredDescription(value) {
    if (!value) return "";
    const container = document.createElement("div");
    container.innerHTML = String(value);
    return cleanText(container.innerText || container.textContent || "");
  }

  function findStructuredJobPosting() {
    const currentJobId = getCurrentLinkedInJobId();
    const postings = [];
    for (const script of document.querySelectorAll("script[type='application/ld+json']")) {
      try {
        collectStructuredJobPostings(JSON.parse(script.textContent || "null"), postings);
      } catch {}
    }
    if (!postings.length) return null;
    if (currentJobId) {
      return postings.find((posting) =>
        linkedInJobIdFromUrl(posting?.url) === currentJobId ||
        cleanText(posting?.identifier?.value || posting?.identifier || "") === currentJobId
      ) || null;
    }
    return postings.length === 1 ? postings[0] : null;
  }

  function collectStructuredJobPostings(value, postings) {
    if (!value) return;
    if (Array.isArray(value)) {
      value.forEach((item) => collectStructuredJobPostings(item, postings));
      return;
    }
    if (typeof value !== "object") return;
    const types = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
    if (types.some((type) => String(type || "").toLowerCase() === "jobposting")) postings.push(value);
    collectStructuredJobPostings(value["@graph"], postings);
    collectStructuredJobPostings(value.mainEntity, postings);
  }

  function inferCompanyLogoUrl(detailPane, selectedCard, company = "") {
    const cardImage = selectedCard?.querySelector("img[src], img[data-delayed-url]");
    const cardSrc = getImageSource(cardImage);
    if (cardSrc) return cardSrc;

    const companyKey = normalizeMatchText(company);
    const paneImages = Array.from(detailPane?.querySelectorAll?.("img[src], img[data-delayed-url]") || []);
    const matchingImage = paneImages.find((image) => {
      const label = normalizeMatchText(`${image.alt || ""} ${image.title || ""}`);
      return companyKey && label.includes(companyKey);
    });
    return getImageSource(matchingImage);
  }

  function getImageSource(image) {
    const src = image?.currentSrc || image?.src || image?.dataset?.delayedUrl || "";
    if (!src || src.startsWith("data:")) return "";
    return src;
  }

  function getCleanLines(element) {
    return String(element?.innerText || element?.textContent || "")
      .split(/\r?\n/)
      .map((line) => cleanText(line))
      .filter(Boolean);
  }

  function elementContainsText(element, text) {
    const needle = normalizeMatchText(text);
    return Boolean(needle) && normalizeMatchText(element?.innerText || element?.textContent || "").includes(needle);
  }

  function normalizeMatchText(text) {
    return cleanText(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  }

  function isLikelyCompanyLine(line) {
    const lower = cleanText(line).toLowerCase();
    if (!line || line.length > 90) return false;
    if (isLinkedInPromotion(line) || ["about the job", "about the company", "similar jobs", "show match details", "meet the hiring team", "people you can reach out to"].includes(lower)) return false;
    if (isLikelyLocationOnly(line) && !/,\s*(?:inc\.?|ltd\.?|llc|plc|gmbh|co\.?)$/i.test(line)) return false;
    if (line.includes("\u00b7")) return false;
    if (lower.includes("applicant") || lower.includes("promoted") || lower.includes("easy apply")) return false;
    if (lower.includes("results helpful") || lower.includes("your feedback") || lower.includes("search all jobs")) return false;
    if (/^\(?\d+\)?\s+results?$/.test(lower)) return false;
    if (lower.includes("tel aviv") || lower.includes("hybrid") || lower.includes("remote")) return false;
    if (lower.includes("applied") || lower.includes("week ago") || lower.includes("month ago")) return false;
    if (["premium", "application status", "application submitted", "save", "saved", "apply", "easy apply", "applied", "applied now", "on-site", "full-time", "part-time", "contract"].includes(lower)) return false;
    return true;
  }

  function isLikelyDescriptionLine(line) {
    const lower = line.toLowerCase();
    if (["show more", "show less", "apply", "easy apply", "save"].includes(lower)) return false;
    if (lower.startsWith("people you can reach out to") || lower.startsWith("meet the hiring team")) return false;
    return true;
  }

  function collectDebugCandidates() {
    const detailPane = getDetailPane();
    const companyFromPane = cleanCompany(
      textFromSelectorsIn(detailPane, [
        ".job-details-jobs-unified-top-card__company-name",
        ".jobs-unified-top-card__company-name",
        "a[href*='/company/']",
      ])
    ) || inferCompanyFromPane(detailPane);
    const selectedCard = getSelectedJobCard(companyFromPane);
    return {
      titleSelectors: [
        textFromSelectorsIn(detailPane, [".job-details-jobs-unified-top-card__job-title", ".jobs-unified-top-card__job-title", "h1"]),
        inferTitleFromPane(detailPane),
        inferTitleFromCard(selectedCard),
      ].filter(Boolean),
      companySelectors: [
        textFromSelectorsIn(detailPane, [".job-details-jobs-unified-top-card__company-name", ".jobs-unified-top-card__company-name", "a[href*='/company/']"]),
        inferCompanyFromPane(detailPane),
        inferCompanyFromCard(selectedCard),
      ].filter(Boolean),
      selectedCardText: getCleanLines(selectedCard).slice(0, 12),
      detailPaneText: getCleanLines(detailPane).slice(0, 20),
    };
  }

  async function writeDebugLog(entry) {
    const { hireLevelDebugLog = [] } = await safeStorageGet("hireLevelDebugLog");
    const nextLog = Array.isArray(hireLevelDebugLog) ? hireLevelDebugLog.slice(-24) : [];
    nextLog.push(sanitizeLogEntry({ ...entry, at: new Date().toISOString() }));
    await safeStorageSet({ hireLevelDebugLog: nextLog });
  }

  function sanitizeLogEntry(entry) {
    if (!entry?.job?.companyLogoDataUrl) return entry;
    return { ...entry, job: { ...entry.job, companyLogoDataUrl: "[embedded image]" } };
  }

  async function safeStorageGet(keys) {
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.id) return {};
      return await chrome.storage.local.get(keys);
    } catch {
      return {};
    }
  }

  async function safeStorageSet(values) {
    try {
      if (typeof chrome === "undefined" || !chrome.runtime?.id) return false;
      await chrome.storage.local.set(values);
      return true;
    } catch {
      return false;
    }
  }

  async function cacheCompanyLogo(url) {
    if (!url || typeof chrome === "undefined" || !chrome.runtime?.id) return "";
    try {
      const response = await chrome.runtime.sendMessage({ type: "HIRELEVEL_CACHE_IMAGE", url });
      return response?.ok && typeof response.dataUrl === "string" ? response.dataUrl : "";
    } catch {
      return "";
    }
  }

  function isVisible(element) {
    if (!(element instanceof Element) || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  }

  async function handleStorageChange(changes, areaName) {
    if (areaName !== "local") return;
    const resultKey = latestCaptureId ? `hireLevelCaptureResult_${latestCaptureId}` : "";
    const result = resultKey ? changes[resultKey]?.newValue : null;
    if (result) {
      if (result.action === "existing") flash(document.getElementById(buttonId), "Job already exists", "#b42318");
      try {
        await chrome.storage.local.remove(resultKey);
      } catch {}
    }
    const boardChoicesChanged = changes.hireLevelBoards && haveBoardChoicesChanged(changes.hireLevelBoards);
    if (!boardChoicesChanged && !changes.hireLevelTheme) return;
    document.getElementById(wrapperId)?.remove();
    addCaptureControls();
  }

  function haveBoardChoicesChanged(change) {
    const summarize = (boards) =>
      (Array.isArray(boards) ? boards : []).map((board) => ({ id: board.id || "", name: board.name || "" }));
    return JSON.stringify(summarize(change.oldValue)) !== JSON.stringify(summarize(change.newValue));
  }

  function textFromSelectorsIn(root, selectors) {
    if (!root) return "";
    for (const selector of selectors) {
      const element = Array.from(root.querySelectorAll(selector)).find(isVisible) || root.querySelector(selector);
      const text = cleanText(element?.innerText || element?.textContent || "");
      if (text) return text;
    }
    return "";
  }

  function textsFromSelectorsIn(root, selectors) {
    if (!root) return [];
    return selectors
      .map((selector) => {
        const element = Array.from(root.querySelectorAll(selector)).find(isVisible) || root.querySelector(selector);
        return cleanText(element?.innerText || element?.textContent || "");
      })
      .filter(Boolean);
  }

  function cleanCompany(text) {
    return cleanText(text).split(/\s*[·|]\s*/)[0]
      .replace(/\s+\d[\d.,]*[km]?\+?\s+followers?\s*$/i, "")
      .trim();
  }

  function cleanText(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function createCaptureId() {
    return `capture-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function getPendingJobKey(captureId) {
    return `pendingHireLevelJob_${captureId}`;
  }

  function getCaptureIdentity(job) {
    return job?.source && job?.externalId ? `${job.source}:${job.externalId}` : job?.url || "";
  }

  function flash(button, text, color) {
    if (!button) return;
    if (!button.dataset.hireLevelDefaultText) {
      button.dataset.hireLevelDefaultText = button.textContent;
      button.dataset.hireLevelDefaultBackground = button.style.background;
    }
    window.clearTimeout(button.hireLevelFlashTimer);
    button.textContent = text;
    button.style.background = color;
    button.hireLevelFlashTimer = window.setTimeout(() => {
      button.textContent = button.dataset.hireLevelDefaultText;
      button.style.background = button.dataset.hireLevelDefaultBackground;
    }, 2500);
  }
})();
