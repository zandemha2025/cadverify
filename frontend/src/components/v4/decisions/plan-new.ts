import type { Issue } from "./plan-quantities";
import { finishCalendar, minor, validScenarioName, type Sector, type Simulation } from "./simulation.ts";

type Format = "text" | "count" | "positive" | "currency" | "amount" | "percent" | Record<string, string>;
type Entry = [name: string, label: string, format?: Format, optional?: boolean];
type Section = { title: string; hint: string; fields: Entry[]; together?: boolean };

const yesNo = { yes: "Yes", no: "No" };
export const toolingActions = {
  reuse: "Reuse", refurbish: "Refurbish", replace: "Replace", "second tool": "Second tool", outsource: "Outsource",
};
const title: Entry = ["title", "Scenario name"];
const schedule: Section = {
  title: "Shared equipment · optional",
  hint: "Test a separate job against one equipment window. Use minutes from the start of day one. Leave the entire section blank to skip it.",
  together: true,
  fields: [
    ["resource", "Equipment ID"],
    ["job", "Job ID"],
    ["window_start", "Window opens at minute", "count"],
    ["window_end", "Window closes at minute", "positive"],
    ["ready", "Earliest start minute", "count"],
    ["due", "Due minute", "positive"],
    ["duration", "Job duration in minutes", "positive"],
    ["qualified", "Qualification confirmed", yesNo],
    ["material_ready", "Material ready at minute", "count", true],
  ],
};

export const planSections: Record<Sector, Section[]> = {
  spares: [
    {
      title: "Part and intended use",
      hint: "Use the drawing and site identifiers for one part. A stock calculation cannot qualify a part for service.",
      fields: [
        title, ["part", "Part number"], ["revision", "Drawing revision"], ["site", "Site"],
        ["duty", "What does this part do?"], ["geometry", "Geometry reference"], ["commodity", "Part category"],
        ["criticality", "Criticality", { critical: "Critical", noncritical: "Noncritical" }, true],
      ],
    },
    {
      title: "Stock and capacity",
      hint: "Day zero is today. Enter the available time on one station and the time this lot would need, if known.",
      fields: [
        ["on_hand", "Pieces on hand", "count"], ["reserved", "Reserved pieces", "count"],
        ["review_day", "Review day", "count"], ["station", "Workstation"],
        ["job_minutes", "Minutes needed for the lot", "count", true],
        ["available_minutes", "Free minutes at the station", "count", true],
      ],
    },
    {
      title: "Stock movement · optional",
      hint: "Add one issue or receipt. Use a positive count for either. Only confirmed movements affect the balance. You can add more after preview.",
      together: true,
      fields: [
        ["movement_id", "Movement ID"],
        ["movement_type", "Movement type", { issue: "Issue from stock", receipt: "Receive stock" }],
        ["movement_day", "Movement day", "count"], ["movement_units", "Movement pieces", "positive"],
        ["confirmed", "Movement confirmed", yesNo],
      ],
    },
    {
      title: "Lot and costs",
      hint: "The lot size is for cost comparison. It does not remove stock. Use a three-letter currency code and leave unknown amounts blank.",
      fields: [
        ["quantity", "Pieces in the lot", "positive"], ["currency", "Currency code", "currency"],
        ["baseline", "Baseline lot cost", "amount", true], ["price", "Unit price", "amount", true],
        ["freight", "Freight for the lot", "amount", true], ["qualification", "Qualification cost", "amount", true],
        ["comparable", "Same scope and terms confirmed", yesNo, true],
      ],
    },
    schedule,
  ],
  tooling: [
    {
      title: "Product and size",
      hint: "Start with one size. Each side needs its own use ID and geometry reference. Add sizes and alternatives after preview.",
      fields: [
        title, ["style", "Style"], ["season", "Season"], ["market", "Market"], ["size", "Size"],
        ["revision", "Design revision"],
        ["intent", "Intended use", { trial: "Trial", prototype: "Prototype", production: "Production" }],
        ["left_id", "Left use ID"], ["right_id", "Right use ID"],
        ["left_mesh", "Left geometry reference"], ["right_mesh", "Right geometry reference"],
      ],
    },
    {
      title: "Fixture and location",
      hint: "Record the current tool location and planned site separately. Site checks need order and transfer days. Leave unknown days blank. Other processes require engineering review.",
      fields: [
        ["process", "Process", { inspection_fixture: "Inspection fixture", other: "Other process" }],
        ["fixture", "Fixture ID"], ["tool_revision", "Fixture revision"], ["serial", "Tool serial number"],
        ["tool_site", "Current tool site"], ["site", "Planned production site"],
        ["order_day", "Planned order day", "count", true], ["transfer_day", "Planned transfer day", "count", true],
        ["run_day", "Planned run day", "count"],
        ["sides", "Sides the tool can make", { both: "Both sides", L: "Left only", R: "Right only" }, true],
        ["rated", "Rated life in cycles", "positive"], ["counter", "Used cycles", "count"],
        ["reserved", "Cycles reserved for other work", "count"],
      ],
    },
    {
      title: "Order and shift",
      hint: "Enter the number of good pairs needed. Without a yield estimate, the number of starts stays unknown.",
      fields: [
        ["quantity", "Usable pairs needed", "positive"], ["paired_yield_percent", "Expected yield (%)", "percent", true],
        ["shift_min", "Shift minutes", "count"], ["committed_min", "Minutes already committed", "count"],
        ["minutes_per_start", "Minutes per start", "positive"], ["setup_min_per_size", "Setup minutes per size", "count"],
      ],
    },
    {
      title: "Tooling option and costs",
      hint: "Start with one option. Leave unknown costs and targets blank. Enter known amounts in US dollars.",
      fields: [
        ["action", "Option to check", toolingActions],
        ["stop_min", "Stopped minutes", "count"], ["available_cycles", "Cycles available for this option", "count"],
        ["start_cost", "Cost per start · USD", "amount", true], ["setup_cost", "Setup cost per size · USD", "amount", true],
        ["target", "Target per pair · USD", "amount", true], ["fee", "Option fee · USD", "amount", true],
      ],
    },
    schedule,
  ],
};

export function planValueError(format: Format, text: string): string | null {
  if (typeof format === "object") return Object.hasOwn(format, text) ? null : "Choose a listed option.";
  if (format === "text") return validScenarioName(text) ? null : "Enter up to 160 characters on one line.";
  if (format === "currency") return /^[a-zA-Z]{3}$/.test(text) ? null : "Use three letters for the currency.";
  if (format === "amount") {
    if (/^\d{1,11}(\.\d{1,2})?$/.test(text) && Number(text) <= 10_000_000_000) return null;
    return "Use an amount from 0 to 10,000,000,000 with up to two decimal places.";
  }
  const min = format === "count" ? 0 : 1;
  const max = format === "percent" ? 100 : 100_000_000;
  if (/^\d{1,24}$/.test(text) && Number(text) >= min && Number(text) <= max) return null;
  return "Use a whole number from " + min + " to " + max.toLocaleString("en-US") + ".";
}

type Values = Record<string, string>;
const optionalCount = (value: string) => value ? Number(value) : null;

function spareInputs(v: Values) {
  const criticality = v.criticality || null;
  return {
    scope: { duty: v.duty, criticality, allowed: [] },
    usages: [{
      org: "demo", part: v.part, site: v.site, revision: v.revision, duty: v.duty,
      geometry: v.geometry, criticality, match: "missing",
    }],
    baseline: {
      drawing: v.revision, tolerance_um: null, inspection: null, lot: null, prepared_by: null, grade: null,
      form: null, instructions: null, specification: null, bom: null,
    },
    source: null,
    stock: { on_hand: Number(v.on_hand), reserved: Number(v.reserved), events: [] },
    movements: v.movement_id ? [{
      id: v.movement_id, day: Number(v.movement_day), kind: v.movement_type,
      quantity: Number(v.movement_units) * (v.movement_type === "issue" ? -1 : 1), confirmed: v.confirmed === "yes",
    }] : [],
    review_day: Number(v.review_day),
    commodity: v.commodity,
    jobs: [{ [v.station]: optionalCount(v.job_minutes) }],
    free_minutes: { [v.station]: optionalCount(v.available_minutes) },
    plants: [],
    alternatives: [],
    cost: {
      quantity: Number(v.quantity), currency: v.currency.toUpperCase(), comparable: v.comparable === "yes",
      baseline_cents: minor(v.baseline), freight_cents: minor(v.freight),
      qualification_cents: minor(v.qualification), price_cents: minor(v.price),
    },
    content: { total_cents: null, rows: [] },
  };
}

function toolingInputs(v: Values) {
  const uses = (["L", "R"] as const).map((side) => ({
    side, id: side === "L" ? v.left_id : v.right_id, mesh: side === "L" ? v.left_mesh : v.right_mesh,
    size: v.size, market: v.market, revision: v.revision, unit: "pair",
    fixture: v.fixture, fixture_revision: null, approved_fixtures: [], match: "missing",
    style: v.style, season: v.season, intent: v.intent,
  }));
  return {
    process: v.process,
    uses,
    facility: {
      site: v.site, run_day: Number(v.run_day), qualified_site: null, scope: "fixture", status: "unknown", expires: null,
      ...(v.order_day ? { order_day: Number(v.order_day) } : {}),
      ...(v.transfer_day ? { transfer_day: Number(v.transfer_day) } : {}),
    },
    tool: {
      serial: v.serial, fixture: v.fixture, site: v.tool_site, revision: v.tool_revision,
      enabled_sides: v.sides === "both" ? ["L", "R"] : v.sides ? [v.sides] : [],
      rated: Number(v.rated), counter: Number(v.counter), reserved: Number(v.reserved),
    },
    evidence: [],
    applicability: { required: [], lot: null, edition: null },
    transfer: null,
    accepted_pairs: { [v.size]: Number(v.quantity) },
    paired_yield_percent: optionalCount(v.paired_yield_percent),
    shift_min: Number(v.shift_min),
    committed_min: Number(v.committed_min),
    minutes_per_start: Number(v.minutes_per_start),
    setup_min_per_size: Number(v.setup_min_per_size),
    cost_cents_per_start: minor(v.start_cost),
    setup_cents_per_size: minor(v.setup_cost),
    target_cents_per_pair: minor(v.target),
    options: [{
      action: v.action, fee_cents: minor(v.fee), stop_min: Number(v.stop_min), available_cycles: Number(v.available_cycles),
    }],
  };
}

function portfolio(v: Values) {
  if (!v.job) return { calendars: {}, jobs: [] };
  return {
    calendars: { [v.resource]: [[Number(v.window_start), Number(v.window_end)]] },
    jobs: [{
      id: v.job, resources: [v.resource], minutes: Number(v.duration), ready: Number(v.ready), due: Number(v.due),
      qualified: v.qualified === "yes", material_ready: optionalCount(v.material_ready),
    }],
  };
}

function requestFor(sector: Sector, v: Values, usage: { id: string; version: number } | null) {
  const inputs = sector === "spares"
    ? { spares: spareInputs(v), portfolio: portfolio(v) }
    : { tooling: toolingInputs(v), portfolio: portfolio(v) };
  return { sector, inputs, ...(usage ? { usage_id: usage.id, usage_version: usage.version } : {}) };
}

export function fullPlan(sector: Sector, data: FormData, usage: { id: string; version: number } | null) {
  const values: Values = {};
  function issue(field: string, message: string): { issue: Issue } {
    return { issue: { field, message } };
  }
  for (const group of planSections[sector]) {
    for (const [name] of group.fields) values[name] = String(data.get(name) ?? "").trim();
    if (group.together && !group.fields.some(([name]) => values[name])) continue;
    for (const [name, label, format = "text", optional] of group.fields) {
      const text = values[name];
      if (!text) {
        if (optional) continue;
        return issue(name, "Complete “" + label + "” to continue.");
      }
      const error = planValueError(format, text);
      if (error) return issue(name, label + " — " + error);
    }
  }
  if (values.job && Number(values.window_start) >= Number(values.window_end))
    return issue("window_end", "The equipment window must close after it opens.");
  if (sector === "tooling" && values.left_id === values.right_id)
    return issue("right_id", "Enter different use IDs for the left and right sides.");
  const request = requestFor(sector, values, usage);
  const timing = finishCalendar(request.inputs);
  if (timing) return issue(timing.field, timing.message);
  return { title: values.title, request };
}

function sameInputs(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b))
    return false;
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) =>
    Object.hasOwn(b, key) && sameInputs(value, (b as Record<string, unknown>)[key]),
  );
}

export function matchesFullPlan(receipt: Simulation, request: ReturnType<typeof requestFor>) {
  return receipt.sector === request.sector && receipt.synthetic === true &&
    receipt.usage_id === (request.usage_id ?? null) && receipt.usage_version === (request.usage_version ?? null) &&
    /^[a-f0-9]{64}$/.test(receipt.input_sha256) && /^[a-f0-9]{64}$/.test(receipt.result_sha256) &&
    !!receipt.report?.sector && !!receipt.report.portfolio && sameInputs(receipt.inputs, request.inputs);
}
