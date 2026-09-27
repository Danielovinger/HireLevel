const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const captureSource = fs.readFileSync(path.join(__dirname, "..", "extension", "linkedin-capture.js"), "utf8");

// A small DOM tree, rather than canned selector responses: queries walk actual
// descendants in document order and support the selectors used by the scraper.
// This makes lower-page headings compete with the real header just as they do
// in LinkedIn's DOM, without adding a production or test package dependency.
function splitSelector(value, separator) {
  const parts = [];
  let current = "";
  let depth = 0;
  let quote = "";
  for (const character of value) {
    if (quote) {
      current += character;
      if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"') quote = character;
    if (character === "[") depth += 1;
    if (character === "]") depth -= 1;
    if (!depth && !quote && separator(character)) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else current += character;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function matchesSimple(element, selector) {
  const attributes = [...selector.matchAll(/\[([^\]]+)\]/g)];
  let remaining = selector.replace(/\[[^\]]+\]/g, "");
  for (const [, expression] of attributes) {
    const match = expression.match(/^([^\s~|^$*=]+)\s*(?:([*^$~|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))\s*(i)?)?$/i);
    assert.ok(match, `Unsupported fixture attribute selector: ${expression}`);
    const [, name, operator, doubleQuoted, singleQuoted, bare, insensitive] = match;
    let actual = element.getAttribute(name);
    if (actual === null) return false;
    if (!operator) continue;
    let expected = doubleQuoted ?? singleQuoted ?? bare;
    if (insensitive) { actual = actual.toLowerCase(); expected = expected.toLowerCase(); }
    if (operator === "=" && actual !== expected) return false;
    if (operator === "*=" && !actual.includes(expected)) return false;
    if (operator === "^=" && !actual.startsWith(expected)) return false;
    if (operator === "$=" && !actual.endsWith(expected)) return false;
    if (operator === "~=" && !actual.split(/\s+/).includes(expected)) return false;
  }
  const tag = remaining.match(/^[\w*-]+/);
  if (tag && tag[0] !== "*" && element.tagName.toLowerCase() !== tag[0].toLowerCase()) return false;
  remaining = remaining.replace(/^[\w*-]+/, "");
  const identities = [...remaining.matchAll(/([.#])([\w-]+)/g)];
  for (const [, type, value] of identities) {
    if (type === "#" && element.id !== value) return false;
    if (type === "." && !(element.getAttribute("class") || "").split(/\s+/).includes(value)) return false;
  }
  remaining = remaining.replace(/[.#][\w-]+/g, "");
  assert.equal(remaining, "", `Unsupported fixture selector: ${selector}`);
  return true;
}

class FixtureElement {
  constructor(tag, attributes = {}, text = "", children = []) {
    this.tagName = tag.toUpperCase();
    this.attributes = { ...attributes };
    this.text = text;
    this.children = [];
    this.parentElement = null;
    this.hidden = false;
    this.style = {};
    children.forEach((child) => this.appendChild(child));
  }
  appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? String(this.attributes[name]) : null; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  get id() { return this.getAttribute("id") || ""; }
  get href() { return new URL(this.getAttribute("href") || "", "https://www.linkedin.com").href; }
  get content() { return this.getAttribute("content") || ""; }
  get src() { return this.getAttribute("src") || ""; }
  get alt() { return this.getAttribute("alt") || ""; }
  get title() { return this.getAttribute("title") || ""; }
  get dataset() {
    return Object.fromEntries(Object.entries(this.attributes).filter(([name]) => name.startsWith("data-")).map(([name, value]) => [name.slice(5).replace(/-([a-z])/g, (_, character) => character.toUpperCase()), value]));
  }
  get innerText() { return [this.text, ...this.children.map((child) => child.innerText)].filter(Boolean).join("\n"); }
  get textContent() { return this.innerText; }
  set innerHTML(value) { this.text = String(value).replace(/<[^>]+>/g, " "); this.children = []; }
  get isConnected() { return this.connected || Boolean(this.parentElement?.isConnected); }
  getBoundingClientRect() { return { width: this.hidden ? 0 : 300, height: this.hidden ? 0 : 40, top: 0, left: 0 }; }
  *descendants() { for (const child of this.children) { yield child; yield* child.descendants(); } }
  matches(selector) {
    return splitSelector(selector, (character) => character === ",").some((part) => {
      const chain = splitSelector(part, (character) => /\s/.test(character));
      let current = this;
      if (!matchesSimple(current, chain.pop())) return false;
      while (chain.length) {
        const ancestor = chain.pop();
        current = current.parentElement;
        while (current && !matchesSimple(current, ancestor)) current = current.parentElement;
        if (!current) return false;
      }
      return true;
    });
  }
  querySelectorAll(selector) { return [...this.descendants()].filter((element) => element.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  contains(other) { return this === other || [...this.descendants()].includes(other); }
  compareDocumentPosition(other) {
    let root = this;
    while (root.parentElement) root = root.parentElement;
    const order = [root, ...root.descendants()];
    return order.indexOf(this) < order.indexOf(other) ? 4 : order.indexOf(this) > order.indexOf(other) ? 2 : 0;
  }
}

const element = (tag, attributes = {}, text = "", children = []) => new FixtureElement(tag, attributes, text, children);
const text = (value) => element("div", {}, value);
const description = () => element("section", { id: "job-details" }, "", [
  element("h2", {}, "About the job"),
  text("We are looking for an application engineer to design customer solutions and work with our engineering team on exciting projects."),
]);
const detail = (children) => element("div", { class: "scaffold-layout__detail" }, "", children);
const card = (id, title = "Application Engineer", company = "Johnson Electric", attributes = {}) => element("li", {
  class: "jobs-search-results-list__list-item", role: "listitem", ...attributes,
}, "", [element("a", { href: `/jobs/view/${id}/`, class: "job-card-list__title--link" }, title), text(company)]);

function scraper(children, options = {}) {
  const head = element("head", {}, "", options.head || []);
  const body = element("body", {}, "", children);
  const documentElement = element("html", {}, "", [head, body]);
  documentElement.connected = true;
  const document = {
    documentElement, head, body, title: options.title || "Jobs | LinkedIn",
    querySelector: (selector) => documentElement.querySelector(selector),
    querySelectorAll: (selector) => documentElement.querySelectorAll(selector),
    createElement: (tag) => element(tag),
    getElementById: (id) => documentElement.querySelector(`#${id}`),
  };
  const context = vm.createContext({
    document, location: { href: options.url || "https://www.linkedin.com/jobs/search/?currentJobId=100" },
    Element: FixtureElement, HTMLElement: FixtureElement, Node: { DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    getComputedStyle: (node) => ({ display: node.hidden ? "none" : "block", visibility: "visible" }),
    URL, Date, console,
  });
  assert.match(captureSource, /^  init\(\);$/m, "The test only replaces scraper initialization, not extraction logic");
  const instrumented = captureSource.replace(/^  init\(\);$/m, `
    globalThis.capture = { scrapeLinkedInJob, getSelectedJobCard, rememberSelectedJobCard,
      findStructuredJobPosting, isLikelyJobTitle, cleanCompany };
    return;
  `);
  vm.runInContext(instrumented, context, { filename: "linkedin-capture.js" });
  return context.capture;
}

test("screenshot layout captures the top role instead of hiring insights or company followers", () => {
  const pane = detail([
    text("Johnson Electric"), text("Application Engineer"), text("Ramat Gan, Tel Aviv District, Israel"),
    text("Promoted by hirer · 4 days ago · Over 100 applicants"), text("Apply"), text("Save"), description(),
    element("h2", {}, "Unlock hiring insights on Johnson Electric"),
    text("See the latest hiring trends"), element("h2", {}, "About the company"),
    element("a", { href: "/company/johnson-electric/" }, "Johnson Electric\n262,753 followers"),
  ]);
  const selected = card("100");
  const capture = scraper([element("ul", { class: "jobs-search-results-list" }, "", [card("900", "Project Manager", "Unrelated Company"), selected]), pane]);
  const job = capture.scrapeLinkedInJob();
  assert.equal(job.title, "Application Engineer");
  assert.equal(job.company, "Johnson Electric");
  assert.equal(job.externalId, "100");
  assert.match(job.description, /design customer solutions/);
  assert.doesNotMatch(job.description, /hiring insights|followers/);
});

test("a generic h2 job header before the description is recoverable without a selected result card", () => {
  const capture = scraper([detail([
    text("Johnson Electric"), element("h2", {}, "Application Engineer"), text("Ramat Gan, Israel"), text("Apply"), description(),
    element("h2", {}, "Unlock hiring insights on Johnson Electric"),
    element("a", { href: "/company/johnson-electric/" }, "Johnson Electric\n262,753 followers"),
  ])]);
  const job = capture.scrapeLinkedInJob();
  assert.equal(job.title, "Application Engineer");
  assert.equal(job.company, "Johnson Electric");
});

test("LinkedIn is accepted as a legitimate employer in the header and selected card", () => {
  for (const useCard of [false, true]) {
    const headerPane = detail([
      element("h1", {}, "Software Engineer"),
      element("a", { href: "/company/linkedin/", class: "job-details-jobs-unified-top-card__company-name" }, "LinkedIn"),
      description(),
    ]);
    const nodes = useCard ? [
      element("ul", { class: "jobs-search-results-list" }, "", [card("100", "Software Engineer", "LinkedIn")]),
      detail([description(), element("h2", {}, "Unlock hiring insights on LinkedIn")]),
    ] : [headerPane];
    const job = scraper(nodes).scrapeLinkedInJob();
    assert.equal(job.title, "Software Engineer");
    assert.equal(job.company, "LinkedIn", useCard ? "selected card employer" : "header employer");
  }
});

test("a repeated plain role title after h1 is not mistaken for the company", () => {
  const job = scraper([detail([
    element("h1", {}, "Application Engineer"), text("Application Engineer"),
    text("Johnson Electric"), text("Ramat Gan, Israel"), text("Apply"), description(),
  ])]).scrapeLinkedInJob();
  assert.equal(job.title, "Application Engineer");
  assert.equal(job.company, "Johnson Electric");
});

test("a plain span title after a company anchor is recovered before the description", () => {
  const job = scraper([detail([
    element("a", { href: "/company/johnson-electric/" }, "Johnson Electric"),
    element("span", {}, "Application Engineer"), text("Ramat Gan, Israel"), text("Apply"), description(),
    element("h2", {}, "Unlock hiring insights on Johnson Electric"),
  ])]).scrapeLinkedInJob();
  assert.equal(job.title, "Application Engineer");
  assert.equal(job.company, "Johnson Electric");
});

test("a plain role before its company line is recovered despite a lower company card", () => {
  const job = scraper([detail([
    text("Application Engineer"), text("Johnson Electric"), text("Ramat Gan, Israel"), text("Apply"), description(),
    element("h2", {}, "Unlock hiring insights on Johnson Electric"),
    element("a", { href: "/company/johnson-electric/" }, "Johnson Electric\n262,753 followers"),
  ])]).scrapeLinkedInJob();
  assert.equal(job.title, "Application Engineer");
  assert.equal(job.company, "Johnson Electric");
});

test("a matching result card supplies the title when the pane contains only promotional headings", () => {
  const capture = scraper([
    element("ul", { class: "jobs-search-results-list" }, "", [card("900", "Wrong Role", "Other"), card("100")]),
    detail([
      element("a", { href: "/company/johnson-electric/" }, "Johnson Electric"),
      description(), element("h2", {}, "Unlock hiring insights on Johnson Electric"),
    ]),
  ]);
  assert.equal(capture.scrapeLinkedInJob().title, "Application Engineer");
});

test("a standalone job page can locate the real h2 header in main", () => {
  const capture = scraper([element("main", {}, "", [
    element("a", { href: "/company/johnson-electric/" }, "Johnson Electric"),
    element("h2", {}, "Application Engineer"), description(),
    element("h2", {}, "Unlock hiring insights on Johnson Electric"),
  ])], { url: "https://www.linkedin.com/jobs/view/100/" });
  const job = capture.scrapeLinkedInJob();
  assert.equal(job.title, "Application Engineer");
  assert.equal(job.company, "Johnson Electric");
  assert.equal(job.externalId, "100");
});

test("currentJobId card href wins over active cards and job IDs with the same prefix", () => {
  const unrelated = card("900", "Unrelated Role", "Other", { class: "jobs-search-results-list__list-item jobs-search-results-list__list-item--active" });
  const prefix = card("1009", "Wrong Prefix Role", "Other");
  const selected = card("100");
  const capture = scraper([element("ul", { class: "jobs-search-results-list" }, "", [unrelated, prefix, selected])]);
  assert.equal(capture.getSelectedJobCard(), selected);
  assert.equal(capture.scrapeLinkedInJob().title, "Application Engineer");
});

test("a previously clicked card cannot override a newer currentJobId", () => {
  const previous = card("900", "Old Role", "Old Company");
  const selected = card("100");
  const capture = scraper([element("ul", { class: "jobs-search-results-list" }, "", [previous, selected])]);
  capture.rememberSelectedJobCard({ target: previous.querySelector("a") });
  assert.equal(capture.getSelectedJobCard(), selected);
});

test("an unrelated active card is not reused when the URL's selected job is absent", () => {
  const stale = card("900", "Old Role", "Johnson Electric", { class: "jobs-search-results-list__list-item jobs-search-results-list__list-item--active" });
  const capture = scraper([element("ul", { class: "jobs-search-results-list" }, "", [stale])]);
  assert.equal(capture.getSelectedJobCard("Johnson Electric"), null);
});

test("currentJobId query links identify the matching selected card", () => {
  const selected = card("unused");
  selected.querySelector("a").setAttribute("href", "/jobs/search/?currentJobId=100&origin=JOB_SEARCH_PAGE");
  const wrong = card("unused", "Wrong Role", "Other");
  wrong.querySelector("a").setAttribute("href", "/jobs/search/?currentJobId=1009");
  const capture = scraper([element("ul", { class: "jobs-search-results-list" }, "", [wrong, selected])]);
  assert.equal(capture.getSelectedJobCard(), selected);
});

test("visible h1 is preferred over lower headings and cleans verified duplicated titles", () => {
  const staleHeading = element("h1", {}, "Stale Hidden Role");
  staleHeading.hidden = true;
  const capture = scraper([detail([
    staleHeading,
    element("h1", {}, "Application Engineer Application Engineer (Verified job)"),
    element("a", { href: "/company/johnson-electric/", class: "job-details-jobs-unified-top-card__company-name" }, "Johnson Electric"),
    description(), element("h2", {}, "Unlock hiring insights on Johnson Electric"),
  ])]);
  assert.equal(capture.scrapeLinkedInJob().title, "Application Engineer");
});

test("document title is a fallback when the pane offers no usable role", () => {
  const capture = scraper([detail([
    element("a", { href: "/company/johnson-electric/" }, "Johnson Electric"),
    description(), element("h2", {}, "Unlock hiring insights on Johnson Electric"),
  ])], { title: "Application Engineer | LinkedIn" });
  assert.equal(capture.scrapeLinkedInJob().title, "Application Engineer");
});

test("one stale JSON-LD posting is ignored when its job ID disagrees with currentJobId", () => {
  const posting = { "@type": "JobPosting", title: "Stale Role", hiringOrganization: { name: "Stale Company" }, url: "https://www.linkedin.com/jobs/view/900/", identifier: { value: "900" } };
  const capture = scraper([], { head: [element("script", { type: "application/ld+json" }, JSON.stringify(posting))] });
  assert.equal(capture.findStructuredJobPosting(), null);
  assert.notEqual(capture.scrapeLinkedInJob().title, "Stale Role");
});

test("structured data matches complete IDs rather than substring prefixes", () => {
  const postings = [
    { "@type": "JobPosting", title: "Wrong Prefix Role", identifier: { value: "1009" } },
    { "@type": "JobPosting", title: "Application Engineer", identifier: { value: "100" }, hiringOrganization: { name: "Johnson Electric" } },
  ];
  const capture = scraper([], { head: [element("script", { type: "application/ld+json" }, JSON.stringify({ "@graph": postings }))] });
  assert.equal(capture.findStructuredJobPosting()?.title, "Application Engineer");
  assert.equal(capture.scrapeLinkedInJob().title, "Application Engineer");
});

test("job page headings and follower counts are rejected without blocking real role titles", () => {
  const capture = scraper([]);
  for (const noise of ["Unlock hiring insights on Johnson Electric", "About the company", "About the job", "See how you compare to other applicants", "262,753 followers"]) {
    assert.equal(capture.isLikelyJobTitle(noise), false, noise);
  }
  for (const title of ["Application Engineer", "Hiring Manager", "Customer Insights Analyst", "Senior Software Engineer, Platform"]) {
    assert.equal(capture.isLikelyJobTitle(title), true, title);
  }
});

test("company cleanup strips follower suffixes and preserves real numeric company names", () => {
  const capture = scraper([]);
  for (const value of ["Johnson Electric\n262,753 followers", "Johnson Electric 262,753 followers", "Johnson Electric · 262,753 followers"]) {
    assert.equal(capture.cleanCompany(value), "Johnson Electric", value);
  }
  assert.equal(capture.cleanCompany("3M"), "3M");
  assert.equal(capture.cleanCompany("37signals"), "37signals");
});
