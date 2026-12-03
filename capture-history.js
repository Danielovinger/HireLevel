(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.HireLevelCaptureHistory = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DEFAULT_NAMES = {
    saved: "Saved", applied: "Applied", "received-answer": "First Positive Answer",
    interviewing: "Interviewing", offer: "Offer", rejected: "Reject",
  };
  const STAGE_EVENTS = new Set(["created", "captured", "status", "xp"]);
  const list = (value) => Array.isArray(value) ? value : [];
  const clean = (value) => typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  const key = (value) => clean(value).toLowerCase();

  function parseDate(value, allowDateOnly = false) {
    if (typeof value !== "string") return null;
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2}))?$/);
    if (!match || (!allowDateOnly && !match[4])) return null;
    const [, year, month, day, hour, minute, second, zone] = match;
    const calendar = new Date(0);
    calendar.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
    if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() + 1 !== Number(month) || calendar.getUTCDate() !== Number(day)) return null;
    if (hour && (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59)) return null;
    if (zone && zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) return null;
    const at = Date.parse(hour ? value : `${value}T00:00:00Z`);
    return Number.isFinite(at) ? { at, value: hour ? new Date(at).toISOString() : value } : null;
  }

  function defaultIdentity(job) {
    return clean(job.source) && clean(job.externalId)
      ? `${clean(job.source)}:${clean(job.externalId)}`
      : clean(job.url) || clean(job.id);
  }

  // Resolve prose only when its stage name has one possible ID. Metadata from
  // other jobs matters too: a renamed/deleted custom "Applied" stage must not
  // turn legacy text into evidence for the default Applied stage.
  function prepare(board, xpEvents, extraJob) {
    const names = new Map();
    const labels = new Map(Object.entries(DEFAULT_NAMES));
    const addName = (name, id) => {
      name = key(name);
      id = clean(id);
      if (!name || !id) return;
      if (!names.has(name)) names.set(name, new Set());
      names.get(name).add(id);
    };
    Object.entries(DEFAULT_NAMES).forEach(([id, name]) => addName(name, id));
    list(board.columns).forEach((column) => {
      if (!column || !clean(column.id)) return;
      labels.set(clean(column.id), clean(column.name) || clean(column.id));
      addName(column.name, column.id);
    });
    const jobs = list(board.jobs).filter((job) => job && typeof job === "object");
    if (extraJob && !jobs.includes(extraJob)) jobs.push(extraJob);
    jobs.forEach((job) => list(job.timeline).forEach((event) => {
      if (!event || !STAGE_EVENTS.has(event.type)) return;
      [[event.columnId, event.columnName], [event.fromColumnId, event.fromColumnName]].forEach(([id, name]) => {
        addName(name, id);
        if (clean(id) && clean(name) && !labels.has(clean(id))) labels.set(clean(id), clean(name));
      });
    }));
    const xpByJob = new Map();
    list(xpEvents).forEach((event) => {
      if (!event || !clean(board.id) || event.boardId !== board.id || !clean(event.jobId)) return;
      if (!xpByJob.has(event.jobId)) xpByJob.set(event.jobId, []);
      xpByJob.get(event.jobId).push(event);
    });
    return {
      labels, xpByJob,
      resolve(name) {
        const candidates = names.get(key(name));
        return candidates && candidates.size === 1 ? [...candidates][0] : "";
      },
    };
  }

  function collectEvidence(job, context) {
    const points = [];
    const observe = (stage, value, source, order, entry) => {
      if (stage !== "applied" && stage !== "saved") return;
      const date = parseDate(value);
      points.push({ stage, at: date ? date.at : null, source, order, entry });
    };
    list(job.timeline).forEach((event, index) => {
      if (!event || !STAGE_EVENTS.has(event.type)) return;
      let destination = clean(event.columnId);
      let origin = clean(event.fromColumnId);
      if (!destination) {
        const match = clean(event.title).match(/^(?:Added|Captured|Moved) to (.+)$/);
        destination = context.resolve(event.type === "xp" ? event.details : match ? match[1] : "");
      }
      if (!origin && event.type === "status") {
        const match = clean(event.details).match(/^From (.+)\.$/);
        origin = context.resolve(match ? match[1] : "");
      }
      observe(origin, event.at, "timeline", index * 2, false);
      observe(destination, event.at, "timeline", index * 2 + 1, true);
    });
    (context.xpByJob.get(clean(job.id)) || []).forEach((event) => observe(clean(event.columnId), event.earnedAt, "xp", null, true));
    return points;
  }

  function precedes(first, second) {
    if (!first || !second) return false;
    if (first.at !== null && second.at !== null) {
      if (first.at !== second.at) return first.at < second.at;
      if (first.source !== "timeline" || second.source !== "timeline") return false;
      return first.order < second.order;
    }
    // An undated event still has its append position. Separate XP records have
    // no comparable sequence and cannot establish ordering without dates.
    return first.source === "timeline" && second.source === "timeline" && first.order < second.order;
  }

  function summarize(job, context, identity) {
    const points = collectEvidence(job, context);
    const applied = points.filter((point) => point.stage === "applied");
    const hasApplied = clean(job.status) === "applied" || applied.length > 0;
    const entries = applied.filter((point) => point.entry && point.at !== null)
      .sort((a, b) => a.at - b.at || (a.source === "timeline" && b.source === "timeline" ? a.order - b.order : 0));
    const firstEntry = entries[0];
    // Use all Applied evidence here, including undated entries and departures.
    // Otherwise a later return to Saved looks like the original saved capture
    // merely because its earlier Applied event did not retain a timestamp.
    const savedFirst = points.some((point) => point.stage === "saved" && !applied.some((application) => precedes(application, point)));
    const entered = !savedFirst ? parseDate(job.dateApplied, true) : null;
    const knownApplicationTimes = applied.filter((point) => point.at !== null).map((point) => point.at);
    const firstKnownApplication = knownApplicationTimes.length ? Math.min(...knownApplicationTimes) : null;
    const earlierApplicationWithoutEntryDate = applied.some((point) =>
      (!point.entry || point.at === null) && precedes(point, firstEntry));
    let firstAppliedAt = "";
    if (hasApplied) {
      if (entered && (firstKnownApplication === null || entered.at <= firstKnownApplication)) firstAppliedAt = entered.value;
      else if (firstEntry && !earlierApplicationWithoutEntryDate) firstAppliedAt = new Date(firstEntry.at).toISOString();
    }
    const status = clean(job.status);
    return {
      id: clean(job.id), captureId: clean(job.captureId), identity: clean(identity),
      title: clean(job.title), company: clean(job.company), status,
      columnName: context.labels.get(status) || status || "Unknown",
      firstAppliedAt,
      applicationDateStatus: firstAppliedAt ? "known" : !hasApplied && status === "saved" ? "not-applied" : "unknown",
    };
  }

  /**
   * Lightweight, read-only duplicate/repost history. Returns one plain summary
   * per retained job, including its current column and earliest supported first
   * application date. Dates are ISO timestamps for logged events, YYYY-MM-DD
   * for entered calendar dates, or '' when not known. Date status is 'known',
   * 'not-applied' (currently Saved with no Applied evidence), or 'unknown'.
   *
   * A dateApplied field alone never proves application: saved captures set it
   * too. Once application is proven, an earlier entered date is honored unless
   * the job was Saved before applying. Those jobs use their first dated Applied
   * entry instead. Leaving Applied proves membership, but its timestamp is not
   * an entry date. An earlier undated application or departure prevents a later
   * revisit being labeled the first application; a valid original entered date
   * can still resolve it. Missing/invalid timestamps are never replaced by now.
   * Current non-Saved stages with no Applied evidence are reported as unknown;
   * omitted stages and dates are never inferred from the stage's apparent rank.
   */
  function summarizeBoard(board, xpEvents = [], getIdentity = defaultIdentity) {
    board = board || {};
    const context = prepare(board, xpEvents);
    const identify = typeof getIdentity === "function" ? getIdentity : defaultIdentity;
    return list(board.jobs).filter((job) => job && typeof job === "object")
      .map((job) => summarize(job, context, identify(job)));
  }

  function summarizeJob(board, job, xpEvents = [], identity) {
    if (!job || typeof job !== "object") return null;
    return summarize(job, prepare(board || {}, xpEvents, job), identity === undefined ? defaultIdentity(job) : identity);
  }

  return { summarizeBoard, summarizeJob };
});
