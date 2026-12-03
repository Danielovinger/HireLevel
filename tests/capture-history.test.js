const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { summarizeBoard, summarizeJob } = require("../capture-history.js");

const day = (number) => `2026-11-${String(number).padStart(2, "0")}T12:00:00Z`;
const stage = (columnId, at, fromColumnId) => ({ type: fromColumnId ? "status" : "created", columnId, fromColumnId, at });
const job = (status, timeline = [], overrides = {}) => ({ id: "job-1", title: "Engineer", company: "Acme", status, timeline, dateApplied: "2026-11-01", ...overrides });
const board = (jobs, columns = []) => ({ id: "board-1", jobs, columns });
const history = (item, xp = [], columns = []) => summarizeJob(board([item], columns), item, xp);
const xp = (columnId, earnedAt, overrides = {}) => ({ boardId: "board-1", jobId: "job-1", columnId, earnedAt, ...overrides });

test("saved dateApplied is not evidence of application", () => {
  for (const item of [job("saved"), job("saved", [stage("saved", day(1))])]) {
    assert.equal(history(item).applicationDateStatus, "not-applied");
    assert.equal(history(item).firstAppliedAt, "");
  }
});

test("advanced and custom stages with no Applied evidence have unknown application dates", () => {
  for (const status of ["received-answer", "interviewing", "offer", "rejected", "custom-review", ""]) {
    assert.equal(history(job(status)).applicationDateStatus, "unknown", status);
    assert.equal(history(job(status)).firstAppliedAt, "", status);
  }
});

test("a manual job initially added Applied honors its earlier entered application date", () => {
  const result = history(job("applied", [stage("applied", day(15))], { dateApplied: "2026-10-20" }));
  assert.equal(result.firstAppliedAt, "2026-10-20");
  assert.equal(result.applicationDateStatus, "known");
});

test("saved then Applied uses the transition date rather than stale dateApplied", () => {
  const result = history(job("applied", [stage("saved", day(1)), stage("applied", day(12), "saved")]));
  assert.equal(result.firstAppliedAt, "2026-11-12T12:00:00.000Z");
  assert.equal(result.applicationDateStatus, "known");
});

test("a same-timestamp Saved-to-Applied transition still blocks the saved date", () => {
  const result = history(job("applied", [stage("saved", day(12)), stage("applied", day(12), "saved")]));
  assert.equal(result.firstAppliedAt, "2026-11-12T12:00:00.000Z");
});

test("an undated Saved-to-Applied move cannot turn its saved date into an application date", () => {
  const result = history(job("applied", [stage("saved", ""), stage("applied", "", "saved")]));
  assert.equal(result.firstAppliedAt, "");
  assert.equal(result.applicationDateStatus, "unknown");
});

test("current rejected or custom stage keeps first application history and current column", () => {
  const item = job("custom-phone", [stage("saved", day(1)), stage("applied", day(4), "saved"), stage("rejected", day(7), "applied"), stage("custom-phone", day(9), "rejected")]);
  const result = history(item, [], [{ id: "custom-phone", name: "Second chance", type: "custom" }]);
  assert.equal(result.firstAppliedAt, "2026-11-04T12:00:00.000Z");
  assert.equal(result.status, "custom-phone");
  assert.equal(result.columnName, "Second chance");
});

test("revisiting Applied does not replace the first logged application", () => {
  const item = job("applied", [stage("saved", day(1)), stage("applied", day(3), "saved"), stage("rejected", day(5), "applied"), stage("applied", day(10), "rejected")]);
  assert.equal(history(item, [xp("applied", day(3)), xp("applied", day(10))]).firstAppliedAt, "2026-11-03T12:00:00.000Z");
});

test("an undated original application keeps its entered date after Saved and Applied revisits", () => {
  const item = job("applied", [stage("applied", ""), stage("saved", day(5), "applied"), stage("applied", day(10), "saved")]);
  const result = history(item);
  assert.equal(result.firstAppliedAt, "2026-11-01");
  assert.equal(result.applicationDateStatus, "known");
});

test("a dated revisit cannot replace an earlier undated application without a defensible entered date", () => {
  for (const dateApplied of ["", "2026-02-30", "2026-11-07"]) {
    const item = job("applied", [stage("applied", ""), stage("saved", day(5), "applied"), stage("applied", day(10), "saved")], { dateApplied });
    const result = history(item);
    assert.equal(result.firstAppliedAt, "", dateApplied);
    assert.equal(result.applicationDateStatus, "unknown", dateApplied);
  }
});

test("an earlier Applied departure proves a later dated entry is a revisit even without the original entry", () => {
  const item = job("applied", [stage("saved", day(5), "applied"), stage("applied", day(10), "saved")], { dateApplied: "" });
  assert.equal(history(item).firstAppliedAt, "");
  assert.equal(history(item).applicationDateStatus, "unknown");
});

test("later undated application events do not erase a known first entry", () => {
  const item = job("applied", [stage("applied", day(3)), stage("saved", "", "applied"), stage("applied", "", "saved")], { dateApplied: "" });
  assert.equal(history(item).firstAppliedAt, "2026-11-03T12:00:00.000Z");
});

test("dated original XP can resolve an undated first entry before later revisits", () => {
  const item = job("applied", [stage("applied", ""), stage("saved", day(5), "applied"), stage("applied", day(10), "saved")], { dateApplied: "" });
  assert.equal(history(item, [xp("applied", day(1)), xp("applied", day(10))]).firstAppliedAt, "2026-11-01T12:00:00.000Z");
});

test("returning to Saved after initial application does not discard an entered application date", () => {
  const item = job("saved", [stage("applied", day(3)), stage("saved", day(10), "applied")], { dateApplied: "2026-10-31" });
  assert.equal(history(item).firstAppliedAt, "2026-10-31");
  assert.equal(history(item).applicationDateStatus, "known");
});

test("legacy migrated XP with blank dates honors an entered date only for proven applied jobs", () => {
  const oldApplied = history(job("applied"), [xp("applied", "")]);
  assert.equal(oldApplied.firstAppliedAt, "2026-11-01");
  const oldInterview = history(job("interviewing"), [xp("interviewing", "")]);
  assert.equal(oldInterview.firstAppliedAt, "");
  assert.equal(oldInterview.applicationDateStatus, "unknown");
});

test("old XP supplies earliest reliable application timing and ignores other boards/jobs", () => {
  const result = history(job("rejected", [stage("rejected", day(20))], { dateApplied: "" }), [
    xp("applied", day(5)), xp("applied", day(2)),
    xp("applied", day(1), { boardId: "other-board" }),
    xp("applied", day(1), { jobId: "deleted-job" }),
  ]);
  assert.equal(result.firstAppliedAt, "2026-11-02T12:00:00.000Z");
});

test("leaving Applied proves application without claiming the departure was its entry date", () => {
  const result = history(job("rejected", [stage("rejected", day(8), "applied")], { dateApplied: "" }));
  assert.equal(result.applicationDateStatus, "unknown");
  assert.equal(result.firstAppliedAt, "");
});

test("legacy prose survives XP reset and resolves only unambiguous names", () => {
  const item = job("rejected", [
    { type: "created", title: "Captured to Saved", at: day(1) },
    { type: "status", title: "Moved to Applied", details: "From Saved.", at: day(5) },
    { type: "status", title: "Moved to Reject", details: "From Applied.", at: day(8) },
  ]);
  assert.equal(history(item).firstAppliedAt, "2026-11-05T12:00:00.000Z");
  const ambiguous = history(item, [], [{ id: "custom-applied", name: "Applied", type: "custom" }]);
  assert.equal(ambiguous.applicationDateStatus, "unknown");
  assert.equal(ambiguous.firstAppliedAt, "");
});

test("explicit stage IDs distinguish custom Applied columns from default Applied", () => {
  const columns = [{ id: "custom-applied", name: "Applied", type: "custom" }];
  assert.equal(history(job("custom-applied", [stage("custom-applied", day(2))]), [], columns).firstAppliedAt, "");
  assert.equal(history(job("applied", [stage("saved", day(1)), stage("applied", day(2), "saved")]), [], columns).firstAppliedAt, "2026-11-02T12:00:00.000Z");
});

test("renamed custom aliases on another retained job keep old Applied prose ambiguous", () => {
  const target = job("rejected", [{ type: "created", title: "Added to Applied", at: day(1) }]);
  const other = job("custom-review", [{ ...stage("custom-review", day(1)), columnName: "Applied" }], { id: "job-2" });
  const result = summarizeBoard(board([target, other], [{ id: "custom-review", name: "Review" }]), []);
  assert.equal(result[0].applicationDateStatus, "unknown");
});

test("missing and invalid dates remain unknown and impossible calendar dates never roll over", () => {
  for (const invalid of ["", "not-a-date", "2026-02-30", "2026-13-01", "2026-11-03T24:00:00Z", "2026-11-03T12:00:00+25:00"]) {
    const result = history(job("applied", [stage("applied", invalid)], { dateApplied: invalid }));
    assert.equal(result.applicationDateStatus, "unknown", invalid);
    assert.equal(result.firstAppliedAt, "", invalid);
  }
  assert.equal(history(job("applied", [stage("applied", "2024-02-29T12:00:00Z")], { dateApplied: "" })).firstAppliedAt, "2024-02-29T12:00:00.000Z");
});

test("a later edited application field cannot overwrite an earlier recorded application", () => {
  const result = history(job("applied", [stage("applied", day(3))], { dateApplied: "2026-11-10" }));
  assert.equal(result.firstAppliedAt, "2026-11-03T12:00:00.000Z");
});

test("board summaries retain duplicate identities as distinct capture IDs and accept an identity callback", () => {
  const first = job("applied", [], { captureId: "capture-first", source: "linkedin", externalId: "100" });
  const second = job("saved", [], { id: "job-2", captureId: "capture-repost", source: "linkedin", externalId: "100" });
  const summaries = summarizeBoard(board([first, second]), []);
  assert.equal(summaries.length, 2);
  assert.deepEqual(summaries.map((entry) => entry.identity), ["linkedin:100", "linkedin:100"]);
  assert.deepEqual(summaries.map((entry) => entry.captureId), ["capture-first", "capture-repost"]);
  assert.equal(summarizeBoard(board([first]), [], (entry) => `custom:${entry.id}`)[0].identity, "custom:job-1");
});

test("the module is read-only, handles malformed collections, and exposes its browser API", () => {
  const item = Object.freeze(job("applied", Object.freeze([Object.freeze(stage("applied", day(3)))])));
  const input = Object.freeze(board(Object.freeze([item, null])));
  const before = JSON.stringify(input);
  assert.equal(summarizeBoard(input, null).length, 1);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(summarizeBoard(null, null), []);
  assert.equal(summarizeJob({}, null), null);
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "capture-history.js"), "utf8"), context);
  assert.equal(typeof context.HireLevelCaptureHistory.summarizeBoard, "function");
  assert.equal(context.HireLevelCaptureHistory.summarizeJob(input, item).firstAppliedAt, "2026-11-01");
});
