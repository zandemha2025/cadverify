"use strict";
const id = (name) => document.getElementById(name);
const template = document.documentElement.cloneNode(true);
const data = JSON.parse(id("form-data").content.textContent);
const { draft, questions, proofs, sources, unknown } = data;
const nav = Array.from(document.querySelectorAll("nav button"));
const scopeFields = new Map();
const facts = new Map();
const issues = new Map();
const specific = (value) => !unknown.includes(value.trim().toLowerCase());
const sample = "Include time zone, e.g. 2030-01-01T09:00:00Z";
const instant = (value) => /(Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
const validFile = (value) => specific(value) && !/[\\/]/.test(value) && value !== "." && value !== "..";
let previous;
let active = "scope";

function node(parent, tag, caption, style) {
  const el = document.createElement(tag);
  if (caption) el.textContent = caption;
  if (style) el.className = style;
  parent.append(el);
  return el;
}
const names = ["Select source", "Measured", "Provider assurance", "Local simulation", "Planned improvement"];
function edit(container, data, key, title, { hint, select = false, long = false } = {}) {
  const label = node(container, "label", title);
  if (hint) node(label, "span", hint, "hint");
  const field = node(label, select ? "select" : long ? "textarea" : "input");
  if (select)
    sources.forEach((source, i) => {
      node(field, "option", names[i]).value = source;
    });
  field.value = data[key];
  field.autocomplete = "off";
  field.spellcheck = false;
  field.addEventListener("input", () => {
    data[key] = field.value;
    changed();
  });
  return field;
}

function changed() {
  id("status").textContent = "Changes stay in this tab. Save a copy before closing.";
  update();
}

function questionsPanel() {
  const sections = {
    tenant: "Use and location",
    allowed_roles: "Rights and response",
    support_owner: "Coverage and budget",
    exit_terms: "Conditions and exit",
    release: "Release window",
  };
  let div;
  let n = 0;
  for (const [key, prompt] of Object.entries(questions)) {
    if (sections[key]) {
      const row = node(id("questions"), "div", "", "group");
      const heading = node(row, "div");
      node(heading, "span", "0" + ++n, "index");
      node(heading, "h3", sections[key]);
      div = node(row, "div", "", "grid");
    }
    const field = edit(div, draft.scope, key, prompt, {
      hint: key.endsWith("_at") ? sample : "",
      long: !["tenant", "environment", "starts_at", "ends_at", "release"].includes(key),
    });
    scopeFields.set(key, field);
  }
}

function evidencePanel() {
  for (const [key, label] of Object.entries(proofs)) {
    const item = node(id("register"), "details");
    const summary = node(item, "summary");
    if (/^S\d\d$/.test(key)) node(summary, "b", key + " / ");
    summary.append(document.createTextNode(label));
    const state = node(summary, "span");
    const request = node(item, "p", data.guidance[key], "request");
    request.id = "request-" + key;
    const row = node(item, "div", "", "grid");
    const claim = draft.evidence[key];
    const refs = {
      kind: edit(row, claim, "kind", "Source", { select: true }),
      owner: edit(row, claim, "owner", "Accountable owner"),
      environment: edit(row, claim, "environment", "Environment", { hint: "Match the buyer’s deployment name." }),
      file: edit(row, claim, "file", "Redacted filename", {
        hint: "No folder names. Use a file such as review.pdf.",
      }),
      observed: edit(row, claim, "observed", "Observed at", { hint: sample }),
      renew: edit(row, claim, "renew", "Renew by", { hint: sample }),
      limitations: edit(row, claim, "limitations", "What does this evidence leave out?", { long: true }),
    };
    refs.kind.setAttribute("aria-describedby", request.id);
    facts.set(key, { item, state, refs });
  }
}
function addIssue(issue) {
  const item = node(id("issues"), "div", "", "exception");
  const row = node(item, "div", "", "grid");
  const owner = edit(row, issue, "owner", "Accountable owner");
  edit(row, issue, "action", "What needs to change?", { long: true });
  const remove = node(item, "button", "Remove resolved item");
  remove.addEventListener("click", () => {
    draft.exceptions.splice(draft.exceptions.indexOf(issue), 1);
    issues.delete(issue);
    item.remove();
    changed();
    id("add").focus();
  });
  issues.set(issue, owner);
  return owner;
}

function missingScope(key, value) {
  if (!specific(value)) return true;
  if (key === "release") return !/^[a-f0-9]{40}$/.test(value);
  if (key === "fallback_owner") return value.trim().toLowerCase() === draft.scope.support_owner.trim().toLowerCase();
  if (key.endsWith("_at") && !instant(value)) return true;
  if (key === "starts_at") return Date.parse(value) > Date.now();
  if (key === "ends_at") return Date.parse(value) <= Date.now();
  return false;
}
function firstGap(row) {
  for (const key of ["kind", "owner", "environment", "file", "observed", "renew", "limitations"]) {
    const v = row[key];
    if (!specific(v)) return key;
    if (key === "kind" && !["measured", "provider"].includes(v)) return key;
    if (key === "environment" && v !== draft.scope.environment) return key;
    if (key === "file" && !validFile(v)) return key;
    if (key === "observed" && (!instant(v) || Date.parse(v) > Date.now())) return key;
    if (key === "renew" && (!instant(v) || Date.parse(v) <= Date.now())) return key;
  }
}
function update() {
  let pending = [];
  let n = 0,
    m = 0;
  for (const [key, input] of scopeFields) {
    if (missingScope(key, draft.scope[key])) {
      n++;
      pending.push({ step: "scope", input, text: questions[key] });
    }
  }
  for (const [key, { item, state, refs }] of facts) {
    const claim = draft.evidence[key];
    const gap = firstGap(claim);
    const local = claim.kind === "simulation" || claim.kind === "planned";
    state.textContent = local ? "Practice or plan only" : gap ? "Open" : "Awaiting file check";
    if (gap) {
      m++;
      pending.push({ step: "evidence", input: refs[gap], item, text: proofs[key] + " · " + state.textContent });
    }
  }
  for (const [issue, input] of issues) {
    pending.push({
      step: "exceptions",
      input,
      text: (issue.owner || "Unassigned") + " · " + (issue.action || "Describe the exception"),
    });
  }
  const count = (amount, word) => amount + " " + word + (amount === 1 ? "" : "s");
  id("count").textContent = [
    count(n, "open question"),
    count(m, "evidence gap"),
    count(issues.size, "open exception"),
  ].join(" · ");
  id("open").replaceChildren();
  for (const gap of pending) node(id("open"), "li", gap.text);
  if (!pending.length)
    node(
      id("open"),
      "li",
      "All rows filled. File checks, scope matching and all three signatures are still required.",
    );
  id("next").textContent = pending.length ? "Next gap" : "Review handoff";
  return pending;
}

function show(step, focus = true) {
  active = step;
  let idx = 0;
  nav.forEach((button, i) => {
    const name = button.dataset.step;
    id(name).hidden = name !== step;
    if (name === step) {
      button.setAttribute("aria-current", "step");
      idx = i;
    } else button.removeAttribute("aria-current");
  });
  id("advance").textContent = ["Review evidence", "Review exceptions", "View handoff", "Return to scope"][idx];
  update();
  if (focus) {
    const heading = id(step + "-title");
    heading.focus();
    if (innerWidth < 580) heading.scrollIntoView({ block: "start" });
  }
}

for (const button of nav)
  button.addEventListener("click", () => {
    previous = null;
    show(button.dataset.step);
  });
id("advance").addEventListener("click", () =>
  nav[(nav.findIndex((x) => x.dataset.step === active) + 1) % nav.length].click(),
);
id("next").addEventListener("click", () => {
  const pending = update();
  if (!pending.length) {
    show("handoff");
    return;
  }
  const next = pending[(pending.findIndex((x) => x.input === previous) + 1) % pending.length];
  show(next.step, false);
  if (next.item) next.item.open = true;
  previous = next.input;
  next.input.focus({ preventScroll: true });
  next.input.scrollIntoView({ block: "center" });
});
id("add").addEventListener("click", () => {
  const issue = { owner: "", action: "" };
  draft.exceptions.push(issue);
  const field = addIssue(issue);
  changed();
  field.focus();
});
id("print").addEventListener("click", () => window.print());
function download(name, content, type) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  id("status").textContent = "Check your downloads for " + name + ". Store the file privately.";
}

id("save").addEventListener("click", () => {
  // Keep the same script hash and escape every answer as text, including literal markup.
  template.querySelector("#form-data").content.textContent = JSON.stringify(data);
  download("customer-review.html", "<!doctype html>\n" + template.outerHTML, "text/html;charset=utf-8");
});
id("export").addEventListener("click", () => {
  download("review-draft.json", JSON.stringify(draft, null, 2) + "\n", "application/json");
});
questionsPanel();
evidencePanel();
draft.exceptions.forEach(addIssue);
show("scope", false);
