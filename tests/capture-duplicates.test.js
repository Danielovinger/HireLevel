const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const helperSource = fs.readFileSync(path.join(__dirname, "..", "extension", "capture-duplicates.js"), "utf8");
const role = { title: "Software Engineer", company: "Acme", source: "linkedin", externalId: "new", captureId: "new-capture", boardId: "target" };
const saved = (extra = {}) => ({ id: "job-1", title: role.title, company: role.company, identity: "linkedin:old", status: "interviewing", columnName: "Technical interview", applicationDateStatus: "known", firstAppliedAt: "2026-11-12", ...extra });
const board = (id, jobs) => ({ id, name: `Board ${id}`, jobs, jobIdentities: jobs.map((job) => job.identity) });

class Element {
  constructor(tag, nodes) {
    this.tagName = tag;
    this.children = [];
    this.style = {};
    this.dataset = {};
    this.listeners = new Map();
    this.attributes = {};
    this.isConnected = true;
    nodes.push(this);
    this.nodes = nodes;
  }
  append(...children) { children.forEach((child) => { child.parent = this; this.children.push(child); }); }
  attachShadow() { this.shadow = new Element("shadow", this.nodes); return this.shadow; }
  setAttribute(name, value) { this.attributes[name] = value; }
  set innerHTML(_value) { throw new Error("Duplicate confirmation must never parse HTML"); }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  dispatch(name) { this.listeners.get(name)?.({ preventDefault() {} }); }
  showModal() { this.open = true; }
  focus() { this.focused = true; }
  remove() { this.isConnected = false; if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this); }
}

function helper(storage = {}) {
  const nodes = [];
  const intervals = new Set();
  const writes = [];
  const reads = [];
  const body = new Element("body", nodes);
  const context = vm.createContext({
    console, Date, URL,
    document: { body, createElement: (tag) => new Element(tag, nodes) },
    window: {
      setInterval: (callback) => { intervals.add(callback); return callback; },
      clearInterval: (callback) => intervals.delete(callback),
    },
    chrome: {
      runtime: { id: "test-extension" },
      storage: { local: {
        get: async (keys) => { reads.push(keys); return storage; },
        set: async (value) => writes.push(value),
      } },
    },
  });
  vm.runInContext(helperSource.replace("Object.freeze({ confirm })", "Object.freeze({ confirm, normalize, isSameRoleCompany, findMatches, applicationDateLabel })"), context);
  return {
    api: context.HireLevelCaptureDuplicates, nodes, body, storage, writes, reads, intervals,
    button: () => new Element("button", nodes),
    answer: (text) => { const button = nodes.find((node) => node.tagName === "button" && node.textContent === text); assert.ok(button, text); button.dispatch("click"); },
  };
}

const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

test("normalization matches Unicode, case, spacing and modest punctuation without losing role distinctions", () => {
  const { api } = helper();
  assert.equal(api.isSameRoleCompany(role, { title: "  Ｓｏｆｔｗａｒｅ\tENGINEER ", company: " ACME " }), true);
  assert.equal(api.isSameRoleCompany({ title: "Front-end Engineer", company: "Acme, Inc." }, { title: "Front–End Engineer", company: "ACME INC" }), true);
  assert.equal(api.isSameRoleCompany({ title: "Research & Development", company: "O’Reilly" }, { title: "Research&Development", company: "O'Reilly" }), true);
  for (const title of ["Senior Software Engineer", "Software Engineering Manager", "Software Engineer II", "Software Developer"]) {
    assert.equal(api.isSameRoleCompany(role, { ...role, title }), false, title);
  }
  assert.equal(api.isSameRoleCompany({ title: "C++ Engineer", company: "Acme" }, { title: "C Engineer", company: "Acme" }), false);
  assert.equal(api.isSameRoleCompany({ title: "C# Engineer", company: "Acme" }, { title: "C Engineer", company: "Acme" }), false);
  assert.equal(api.isSameRoleCompany({ title: ".NET Engineer", company: "Acme" }, { title: "NET Engineer", company: "Acme" }), false);
  assert.equal(api.isSameRoleCompany(role, { ...role, company: "Acme Health" }), false);
  assert.equal(api.isSameRoleCompany({}, {}), false);
});

test("matches reposts across every board and custom column with selected board first", () => {
  const { api } = helper();
  const matches = api.findMatches(role, [board("other", [saved({ id: "other-job", status: "custom", columnName: "Keep in touch" })]), board("target", [saved(), saved({ id: "offer", status: "offer", columnName: "Offer" })])], [], "target");
  assert.deepEqual(Array.from(matches, (match) => match.id), ["job-1", "offer", "other-job"]);
  assert.equal(matches[2].columnName, "Keep in touch");
  assert.equal(api.findMatches({ ...role, title: "Renamed posting", externalId: "old" }, [board("target", [saved()])]).length, 1);
});

test("legacy exact listing match has honest missing details and no fabricated application date", () => {
  const { api } = helper();
  const matches = api.findMatches(role, [{ id: "old", name: "Legacy board", jobIdentities: ["linkedin:new"] }]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].kind, "legacy");
  assert.equal(matches[0].columnName, "Details unavailable");
  assert.equal(api.applicationDateLabel(matches[0]), "Application date not recorded");
});

test("queued captures participate, resolve the active board, and do not double count imported capture IDs", () => {
  const { api } = helper();
  const pending = [
    { ...role, boardId: null, captureId: "queued", status: "saved" },
    { ...role, captureId: "imported", status: "applied" },
    { ...role, captureId: "queued", status: "saved" },
    { ...role },
  ];
  const matches = api.findMatches(role, [board("target", [saved({ captureId: "imported" })])], pending, "target", "target");
  assert.equal(matches.length, 2);
  assert.equal(matches[1].kind, "pending");
  assert.equal(matches[1].boardId, "target");
  assert.equal(matches[1].columnName, "Queued for import · Saved Jobs");
  assert.equal(api.applicationDateLabel(matches[1]), "Not applied yet");
});

test("application dates support calendar dates and timestamps while unknown and unapplied stay distinct", () => {
  const { api } = helper();
  assert.match(api.applicationDateLabel(saved()), /Nov 12, 2026/);
  assert.match(api.applicationDateLabel(saved({ firstAppliedAt: "2026-11-12T12:00:00Z" })), /Nov 12, 2026/);
  assert.equal(api.applicationDateLabel(saved({ firstAppliedAt: "2026-02-31" })), "Application date not recorded");
  assert.equal(api.applicationDateLabel(saved({ applicationDateStatus: "unknown" })), "Application date not recorded");
  assert.equal(api.applicationDateLabel(saved({ applicationDateStatus: "not-applied" })), "Not applied yet");
});

test("queued captures for a removed board use the importer's active-board fallback", () => {
  const { api } = helper();
  const matches = api.findMatches(role, [board("other", []), board("target", [])], [{ ...role, captureId: "queued", boardId: "removed", boardName: "Removed board" }], "target", "target");
  assert.equal(matches[0].boardId, "target");
  assert.equal(matches[0].boardName, "Board target");
});

test("fresh storage is authoritative, no matches proceeds normally without a modal or writes", async () => {
  const fixture = helper({ hireLevelBoards: [board("target", [])] });
  const result = await fixture.api.confirm(role, { selectedBoard: board("target", [saved()]) });
  assert.equal(result.confirmed, true);
  assert.equal(result.allowDuplicate, false);
  assert.equal(fixture.nodes.some((node) => node.tagName === "dialog"), false);
  assert.deepEqual(fixture.reads, [null]);
  assert.deepEqual(fixture.writes, []);
});

test("Yes explicitly allows a duplicate; matching text is rendered safely inside a modal", async () => {
  const malicious = '<img src=x onerror="evil()">';
  const fixture = helper({ hireLevelBoards: [board("target", [saved({ title: malicious, identity: "linkedin:new" })])] });
  const button = fixture.button();
  const resultPromise = fixture.api.confirm(role, { button });
  await flush();
  assert.ok(fixture.nodes.some((node) => node.tagName === "strong" && node.textContent === malicious));
  assert.equal(fixture.nodes.find((node) => node.tagName === "dialog").attributes["aria-labelledby"], "duplicate-heading");
  assert.equal(fixture.nodes.find((node) => node.textContent === "No, cancel").focused, true);
  fixture.answer("Yes, add another");
  const result = await resultPromise;
  assert.equal(result.confirmed, true);
  assert.equal(result.allowDuplicate, true);
  assert.equal(result.matchCount, 1);
  assert.equal(button.focused, true);
  assert.equal(fixture.body.children.length, 0);
  assert.equal(fixture.intervals.size, 0);
  assert.deepEqual(fixture.writes, []);
});

for (const cancelMethod of ["No", "Escape", "stale capture"]) {
  test(`${cancelMethod} cancels without writes and closes the modal`, async () => {
    const fixture = helper({ hireLevelBoards: [board("target", [saved()])] });
    let current = true;
    const resultPromise = fixture.api.confirm(role, { button: fixture.button(), isCurrent: () => current });
    await flush();
    if (cancelMethod === "No") fixture.answer("No, cancel");
    if (cancelMethod === "Escape") fixture.nodes.find((node) => node.tagName === "dialog").dispatch("cancel");
    if (cancelMethod === "stale capture") { current = false; [...fixture.intervals][0](); }
    const result = await resultPromise;
    assert.equal(result.confirmed, false);
    assert.equal(result.allowDuplicate, false);
    assert.deepEqual(fixture.writes, []);
    assert.equal(fixture.body.children.length, 0);
  });
}

test("a second simultaneous confirmation cannot inherit the first confirmation's Yes", async () => {
  const fixture = helper({ hireLevelBoards: [board("target", [saved()])] });
  const first = fixture.api.confirm(role);
  const second = await fixture.api.confirm({ ...role, captureId: "another-click" });
  assert.equal(second.confirmed, false);
  await flush();
  fixture.answer("Yes, add another");
  assert.equal((await first).confirmed, true);
});

test("deleted target board fails safely, while no known boards can check queued captures", async () => {
  await assert.rejects(helper({ hireLevelBoards: [board("other", [])] }).api.confirm(role), /selected board changed/);
  const fixture = helper({ pendingHireLevelJobs: [{ ...role, boardId: null, captureId: "queued", status: "applied", capturedAt: "2026-11-01" }] });
  const pending = fixture.api.confirm({ ...role, boardId: null });
  await flush();
  assert.ok(fixture.nodes.some((node) => String(node.textContent || "").includes("Queued for import")));
  fixture.answer("No, cancel");
  assert.equal((await pending).confirmed, false);
});

function adapter(site, options = {}) {
  const source = fs.readFileSync(path.join(__dirname, "..", "extension", `${site}-capture.js`), "utf8");
  const scraper = { linkedin: "scrapeLinkedInJob", glassdoor: "scrapeGlassdoorJob", generic: "scrapeGenericJob" }[site];
  const button = { dataset: {}, style: {}, textContent: "Add to HireLevel", isConnected: true };
  const note = { value: "Keep this note" };
  const selected = { value: "target" };
  const location = { href: `https://${site}.example/jobs/123` };
  const writes = [];
  let checks = 0;
  const elements = { "hirelevel-capture": button, "hirelevel-note-input": note, "hirelevel-board-select": selected };
  const context = vm.createContext({
    console, Date, URL, location,
    document: { getElementById: (id) => elements[id] },
    chrome: {
      runtime: { id: "test", sendMessage: async () => ({ ok: false }) },
      storage: { local: {
        get: async (key) => key === "hireLevelBoards" ? { hireLevelBoards: [board("target", []), board("other", [])] } : {},
        set: async (value) => { if (options.storageError && Object.keys(value).some((key) => key.startsWith("pendingHireLevelJob_"))) throw new Error("Storage failed"); writes.push(value); },
      } },
    },
    HireLevelCaptureDuplicates: { confirm: async (job, settings) => {
      checks++;
      if (options.confirmError) throw new Error("Could not check duplicates");
      if (options.changeBoard) selected.value = "other";
      if (options.changeUrl) location.href += "?changed";
      if (options.changeNote) note.value = "New note typed while waiting";
      return options.decision || { confirmed: true, allowDuplicate: true, matchCount: 1 };
    } },
    fixtureJob: { ...role, source: site, companyLogoUrl: "" },
  });
  context.window = context;
  context.top = context;
  context.setTimeout = () => 1;
  context.clearTimeout = () => {};
  const instrumented = source.replace(/^  init\(\);$/m, `
    ${scraper} = () => fixtureJob;
    globalThis.runCapture = captureCurrentJob;
    return;
  `);
  vm.runInContext(instrumented, context);
  return { run: () => context.runCapture(), button, note, writes, checks: () => checks, pending: () => writes.flatMap((write) => Object.entries(write).filter(([key]) => key.startsWith("pendingHireLevelJob_"))).map(([, job]) => job) };
}

for (const site of ["linkedin", "glassdoor", "generic"]) {
  test(`${site}: actual capture handler cancels without queue writes or clearing the note`, async () => {
    const fixture = adapter(site, { decision: { confirmed: false, allowDuplicate: false } });
    await fixture.run();
    assert.equal(fixture.pending().length, 0);
    assert.equal(fixture.note.value, "Keep this note");
    assert.equal(fixture.button.dataset.busy, "false");
  });
  test(`${site}: Yes queues an explicitly allowed duplicate with capture ID and snapshots`, async () => {
    const fixture = adapter(site);
    await fixture.run();
    const jobs = fixture.pending();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].allowDuplicate, true);
    assert.match(jobs[0].captureId, /^capture-/);
    assert.equal(jobs[0].boardId, "target");
    assert.equal(jobs[0].notes, "Keep this note");
    assert.equal(fixture.note.value, "");
    assert.equal(fixture.button.dataset.busy, "false");
  });
  for (const failure of ["confirmError", "storageError", "changeBoard", "changeUrl"]) {
    test(`${site}: ${failure} leaves notes and busy state intact without a queue write`, async () => {
      const fixture = adapter(site, { [failure]: true });
      await fixture.run();
      assert.equal(fixture.pending().length, 0);
      assert.equal(fixture.note.value, "Keep this note");
      assert.equal(fixture.button.dataset.busy, "false");
    });
  }
  test(`${site}: later note edits survive a successful earlier capture`, async () => {
    const fixture = adapter(site, { changeNote: true });
    await fixture.run();
    assert.equal(fixture.pending().length, 1);
    assert.equal(fixture.pending()[0].notes, "Keep this note");
    assert.equal(fixture.note.value, "New note typed while waiting");
  });
  test(`${site}: a new nonmatching job has no duplicate override`, async () => {
    const fixture = adapter(site, { decision: { confirmed: true, allowDuplicate: false, matchCount: 0 } });
    await fixture.run();
    assert.equal(fixture.pending().length, 1);
    assert.equal(fixture.pending()[0].allowDuplicate, undefined);
  });
  test(`${site}: simultaneous double clicks only queue one capture`, async () => {
    const fixture = adapter(site);
    await Promise.all([fixture.run(), fixture.run()]);
    assert.equal(fixture.checks(), 1);
    assert.equal(fixture.pending().length, 1);
  });
}

test("the shared confirmation helper loads before every capture adapter", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "extension", "manifest.json"), "utf8"));
  for (const site of ["linkedin", "glassdoor", "generic"]) {
    const script = manifest.content_scripts.find((entry) => entry.js.includes(`${site}-capture.js`));
    assert.ok(script.js.indexOf("capture-duplicates.js") < script.js.indexOf(`${site}-capture.js`));
  }
});
