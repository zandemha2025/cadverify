import { exactMoney, titleCase } from "./domain.ts";
import { R } from "../routes.ts";

export const savedPath = (id: string, v?: number) =>
  R.plan + "?scenario=" + encodeURIComponent(id) + (v ? "&version=" + v : "");
export const scenarioEndpoint = (id: string) => "/planning/scenarios/" + encodeURIComponent(id);

export function canSaveScenario(
  writable: boolean,
  usage: { active: boolean; permissions: readonly string[] } | null,
  historical: boolean,
) {
  if (!writable || historical) return false;
  return !usage || (usage.active && usage.permissions.includes("read") && usage.permissions.includes("write"));
}

export function validScenarioName(name: string) {
  const title = name.trim();
  return title.length > 0 && [...title].length <= 160 && [...title].every((ch) => ch.charCodeAt(0) >= 32);
}

export type Sector = "spares" | "tooling";
export const sectors: Record<Sector, string> = { spares: "Spare parts", tooling: "Footwear tooling" };
export type Metric = {
  label: string;
  value: string | null;
  unit: string;
  source: string;
  scope: string;
  denominator: string | null;
  reason: string | null;
};
type Scheduled = {
  available?: number;
  batches?: { start: number; end: number; units: number }[];
  id: string;
  start: number;
  end: number;
  resources: string[];
  setup_min?: number;
};
type Unscheduled = { id: string; reason: string; alternative_minute?: number | null };
type Comparison = {
  job_id: string;
  selected: string | null;
  changed: { id: string; was: number | null; now: number | null }[];
  routes: {
    id: string | null;
    count: number;
    available: number | null;
    reason: string | null;
    displaced: string[];
    conflicts: number;
  }[];
};
export type CalendarResult = {
  comparison?: Comparison;
  conflict_keys?: string[];
  reservation_conflicts?: {
    reservation: number;
    resource: string;
    start: number;
    end: number;
    reason: string;
    blocked_start: number;
    blocked_end: number;
    alternative_start: number | null;
  }[];
  assignments: Scheduled[];
  unbooked: Unscheduled[];
  zone?: string;
};
type Exposure = {
  denominator: number | null;
  unknown_rows: number;
  unknown_amounts?: number;
  unattributed?: number;
  shares: Record<string, number>;
  top: number | null;
  hhi: number | null;
};
export type Exception = {
  id: string;
  owner: string;
  version: number;
  state: string;
  apply_to: number;
  due_day: number;
  reason: string;
  action: string;
  escalation: string;
  category?: string;
  evidence?: string | null;
};
type MoneyLine = { id: string; amount_cents: number | null; reason: string | null };
export type DatedCandidateGap = { expected: string | null; actual: string | null };
export type DatedFlowGap = { unassigned: string[]; uncovered: string[] };
type PortfolioResult = CalendarResult & {
  cash_hold?: string;
  parent_hhi?: number | null;
  annual_outlay_cents?: number | null;
  discounted_schedule?: { day: number; cents: number }[];
  finance?: {
    currency: string | null;
    cash_currency: string | null;
    addressable_cents: number | null;
    opportunity_cents: number | null;
    order_count: number;
    suppliers: (MoneyLine & { site: string; reference: string | null; currency: string | null })[];
    orders: (MoneyLine & { candidate: string | null; job: string | null })[];
  };
  ledger_hold?: string;
  matched_postings?: boolean;
  order_ledger?: {
    order: string;
    reference: string;
    currency: string;
    period: string;
    terms: string;
    reason: string | null;
    units: number;
    returned: number;
    accepted: number;
    invoice_cents: number;
    credit_cents: number;
    actual_cents: number;
    posted_cents: number | null;
    variance_cents: number | null;
    shared_cents: number;
    difference_cents: number | null;
  }[];
  capital_options?: {
    id: string;
    kind: string | null;
    selected: boolean;
    qualified_in_scenario: boolean;
    orders: string[];
    unassigned_orders: string[];
    annual_net_cents: number | null;
    annual_gross_cents: number | null;
    annual_outlay_cents: number | null;
    initial_cents: number | null;
    npv_cents: number | null;
    dated_flow_gap?: DatedFlowGap;
    dated_candidate_gap?: DatedCandidateGap;
    payback_status: string;
    payback_years: number | null;
    discounted_schedule: { day: number; cents: number }[];
  }[];
  unassigned_orders?: string[];
  supplier_holds?: Record<string, string>;
  supplier_conflicts?: string[];
  spend_conflicts?: string[];
  allocation?: Record<string, number>;
  eligible_suppliers?: string[];
  family_members?: string[];
  unmatched_members?: string[];
  discovered_families?: unknown;
  allocated_cents?: Record<string, number>;
  exposure: Record<string, Record<string, Exposure>>;
  uncovered?: Record<string, number>;
  allocations?: { id: string; orders: string[] }[];
  annual_gross_cents?: number | null;
  annual_net_cents?: number | null;
  initial_cents?: number | null;
  payback_years?: number | null;
  payback_status?: string;
  npv_cents?: number | null;
  dated_flow_gap?: DatedFlowGap;
  dated_candidate_gap?: DatedCandidateGap;
  missing_orders?: string[];
  conflicting_candidates?: string[];
  recovery_days?: number | null;
  unknown_demand?: number;
  differences?: string[];
  missing_fields?: string[];
  affected_occurrences?: string[];
  affected?: string[];
  bom_conflicts?: string[];
  reviewable_family?: boolean;
  net_cents?: number | null;
  currency?: string;
  period?: string;
  accepted?: number;
  actual_cents?: number | null;
  residual_cents?: number | null;
  simulated_benefit_cents?: number | null;
  realized_cents?: number | null;
  identified_cents?: number | null;
  approved_cents?: number | null;
  committed_cents?: number | null;
  charge_conflicts?: unknown;
  stale_exception?: boolean;
};
export type SectorResult = {
  error_each_cents?: number | null;
  invoice_comparison_hold?: string;
  rejected_pieces?: { L: number | null; R: number | null };
  late_starts?: number | null;
  late_shipments?: number | null;
  discarded_cycles?: number | null;
  downtime_minutes?: number | null;
  rework_minutes?: number | null;
  baseline_sha256?: string;
  selected_use?: Record<string, string | null> | null;
  lot_issues?: string[];
  source_issues?: string[];
  lot_reviewed?: boolean;
  facility_status?: string;
  material_review?: Record<
    string,
    {
      hold: boolean;
      required: number | null;
      covered: number | null;
      uncovered: string[];
      adverse: boolean;
      exemption: { reviewer?: string; reason?: string };
    }
  >;
  report_findings?: { reason: string; uses: number }[];
  finance?: {
    currency: string;
    peak_gap: number;
    inventory_exposure_cents: number | null;
    documented_local_cents: number | null;
    excluded_origin_cents: number | null;
    total_cents: number | null;
    origins: { origin?: string; amount: number | null; reference?: string; valid_through?: number | null; reason: string | null }[];
  };
  plan?: string;
  reconciled?: boolean;
  movement_count?: number;
  opening?: number;
  end_balance?: number;
  carrying_basis?: string;
  carrying_cents?: number | null;
  carrying_piece_days?: number | null;
  end_owned?: number | null;
  carrying_hold?: string;
  open_reservations?: Record<string, number>;
  downtime_hold?: string;
  location_conflicts?: string[];
  scope_eligible?: boolean;
  fixture_gap?: { fixture: string; uses: string[]; sizes: string[] };
  conflict_ids?: string[];
  process_review?: boolean;
  reference_matches?: boolean;
  calendar_hold?: string;
  overload_min?: Record<string, number | null>;
  arrival_min?: number | null;
  capacity?: CalendarResult & {
    required_minutes?: Record<string, number>;
    combined_window_min?: number;
    window_conflict?: { job: number; resource: string; end: number } | null;
  };
  first_shortage?: { day: number; units: number } | null;
  break_even_each_cents?: number | null;
  simulated_delta_cents?: number | null;
  timeline?: { day: number; balance: number; change: number; gap: number }[];
  plant_holds?: Record<string, string>;
  eligible_plants?: string[];
  uses?: unknown;
  pairs?: number;
  cycles?: number;
  starts?: Record<string, number>;
  free_min?: number;
  options?: {
    action: string;
    required_min: number;
    fee_ceiling_cents?: number | null;
    shift_needed_min?: number;
    short_min: number;
    total_cents: number | null;
    rounded_pair_cents?: number | null;
    variance_cents?: number | null;
    calendar?: CalendarResult & { arrival_min: number | null; late: boolean };
    over_target_cents: number | null;
    plan: string;
    cycles_short: number;
    cycle_limit?: { rated: number; reserved: number; available: number };
    fee_by_size_cents: Record<string, number> | null;
  }[];
};
export type PlanReport = {
  worksheets?: Record<
    string,
    {
      file_sha256: string;
      rows: number;
      unique: number;
      matched?: boolean;
      scope_counts?: Record<string, number>;
    }
  >;
  status: "hold" | "review";
  summary: string;
  metrics: Metric[];
  blockers: { code: string; message: string; owner: string; action: string }[];
  sector: SectorResult;
  portfolio: PortfolioResult;
  assumptions: string[];
  denied_actions: string[];
};
export type Inputs = Record<string, unknown>;
export type EditField = (path: Path) => void;
export type Simulation = {
  posting_trace?: {
    from_version: number;
    to_version: number;
    actor_id: number;
    changes: {
      order: string;
      field: string;
      before: number | string | null;
      after: number | string | null;
    }[];
  } | null;
  evidence?: {
    sources: {
      source: string;
      current: boolean;
      held: boolean;
      snapshot_hash: string;
      mapping_version?: string;
      linked_rows?: number;
      dependency_rows?: number;
      deviations?: number;
      purchasing?: {
        unit: string;
        order_lines: number;
        received: string;
        outstanding: string;
        cancelled: string;
        invoiced_units?: string;
        pending_receipt_units?: string;
      }[];
    }[];
    receipts: {
      id: string;
      source: string;
      valid_until: string;
      quantity: number;
      unit: string;
      site: string;
      process: string;
      revision: string;
      scope_sha256: string;
    }[];
  };
  sector: Sector;
  inputs: Inputs;
  report: PlanReport;
  synthetic: true;
  usage_id: string | null;
  usage_version: number | null;
  input_sha256: string;
  result_sha256: string;
};
export type Saved = Simulation & {
  title: string;
  id: string;
  version: number;
  latest_version: number;
  created_at: string;
  updated_at: string;
  stale: boolean;
  held_sources: string[];
  reprice: boolean;
  recheck_portfolio?: boolean;
  recheck_footwear?: boolean;
  recheck_industrial?: boolean;
  integrity: boolean;
  review_sha256: string;
  review_state: "unassigned" | "pending" | "reviewed" | "rejected" | "lapsed" | "stale";
  can_review: boolean;
  status: PlanReport["status"];
  summary: string;
  reviews: {
    role: string;
    reviewer: number;
    decision: string;
    current: boolean;
    reason: string;
    expires_at: string;
    recorded_at: string;
  }[];
  pending_reviews: string[];
};
export type Summary = Omit<
  Saved,
  "inputs" | "report" | "reviews" | "pending_reviews" | "review_sha256" | "review_state" | "can_review"
> & {
  quantity_kind?: "stock" | "pairs";
  exception?: Exception;
  opened_at?: string;
  resolution_seconds?: number | null;
  observed_revisions?: number;
  observed_corrections?: number;
  overdue?: boolean;
};
export type Path = (string | number)[];
export type Change = [Path, string | number | boolean | null];

export function readPath(root: unknown, path: Path): unknown {
  let node: unknown = root;
  for (const key of path) {
    if (!node || typeof node !== "object" || !Object.hasOwn(node, key)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}
export function rowsAt(root: unknown, path: Path): Inputs[] {
  const list = readPath(root, path);
  return Array.isArray(list) ? list.filter((x) => !!x && typeof x === "object") : [];
}

export function invoiceRoutes(inputs: Inputs) {
  if (!rowsAt(inputs, ["tooling", "invoices"]).length) return [];
  return rowsAt(inputs, ["tooling", "options"]).map((row) => String(row.action)).sort();
}

export const invoiceObservations = {
  rejected_left: "Rejected left",
  rejected_right: "Rejected right",
  scrap: "Discarded cycles",
  rework_min: "Rework minutes",
  downtime_min: "Downtime minutes",
  scheduled_start: "Scheduled start day",
  actual_start: "Actual start day",
  due: "Due day",
  shipped: "Shipped day",
};

/** Mask unsupported claims in older receipts without rewriting the saved result or its hash. */
export function invoiceComparison(inputs: Inputs, sector: SectorResult) {
  const routes = invoiceRoutes(inputs);
  if (!routes.length) return null;
  const selected = readPath(inputs, ["tooling", "invoice_route"]);
  const route = selected == null && routes.length === 1 ? routes[0] : routes.find((r) => r === selected) ?? null;
  const hold = sector.invoice_comparison_hold ??
    (route ? null : "Choose the invoice comparison route in Invoice reconciliation to see the error per pair.");
  const masked: SectorResult = {};
  if (hold && sector.error_each_cents != null) {
    masked.error_each_cents = null;
    masked.invoice_comparison_hold = hold;
  }
  const excluded = new Set(rowsAt(sector, ["excluded_invoices"]).map((row) => row.id));
  const matched = rowsAt(inputs, ["tooling", "invoices"]).filter((row) => !excluded.has(row.id));
  const missing = (...keys: (keyof typeof invoiceObservations)[]) =>
    !matched.length || matched.some((row) => keys.some((key) => row[key] == null));
  const rejects = sector.rejected_pieces;
  if (rejects) {
    const L = missing("rejected_left") ? null : rejects.L;
    const R = missing("rejected_right") ? null : rejects.R;
    if (L !== rejects.L || R !== rejects.R) masked.rejected_pieces = { L, R };
  }
  if (sector.late_starts != null && missing("scheduled_start", "actual_start")) masked.late_starts = null;
  if (sector.late_shipments != null && missing("due", "shipped")) masked.late_shipments = null;
  if (sector.discarded_cycles != null && missing("scrap")) masked.discarded_cycles = null;
  if (sector.downtime_minutes != null && missing("downtime_min")) masked.downtime_minutes = null;
  if (sector.rework_minutes != null && missing("rework_min")) masked.rework_minutes = null;
  return { route, hold, sector: Object.keys(masked).length ? { ...sector, ...masked } : sector };
}

export function untypedRouteCosts(route: Inputs) {
  return !route.kind && ["annual_extras", "initial_extras"].some(
    (key) => Object.keys((route[key] as Inputs) ?? {}).length > 0,
  );
}

/** The stored supplier ledger already combines exact replays of one supplier row. */
function repeatedSpend(ledger: PortfolioResult["finance"]) {
  const sources = new Set<string>();
  const repeated = new Set<string>();
  for (const { reference } of ledger?.suppliers ?? []) {
    if (!reference) continue;
    if (sources.has(reference)) repeated.add(reference);
    sources.add(reference);
  }
  return repeated;
}

/** Hide older totals with incomplete sources without rewriting the saved report. */
export function financeView(plan: Simulation): Simulation {
  const saved = plan.report.portfolio;
  if (!saved) return plan;
  const stock = plan.report.sector;
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const row of stock?.finance?.origins ?? []) {
    if (!row.reference) continue;
    if (seen.has(row.reference)) repeated.add(row.reference);
    seen.add(row.reference);
  }
  const hideCredit = stock?.finance?.origins?.some(row =>
    !row.reason && row.reference && repeated.has(row.reference));
  const hideCarrying = plan.sector === "spares" && stock?.carrying_cents != null &&
    stock.carrying_basis !== "owned-stock-v1";
  const suppliers = rowsAt(plan.inputs, ["portfolio", "suppliers"]);
  const duplicateSpend = repeatedSpend(saved.finance);
  const ambiguous = duplicateSpend.size > 0;
  const hideSpend = (ambiguous || (!saved.finance?.currency && suppliers.length > 0)) &&
    (saved.finance?.addressable_cents != null || saved.parent_hhi != null ||
      Object.values(saved.exposure ?? {}).some((group) => group.spend?.denominator != null));
  let hold: string | undefined;
  if (!saved.cash_hold && readPath(plan.inputs, ["portfolio", "cash"])) {
    if (rowsAt(plan.inputs, ["portfolio", "cash", "candidates"]).some(untypedRouteCosts))
      hold = "Choose a route type for each investment alternative before comparing route costs.";
    else if (!saved.finance?.cash_currency) hold = "Missing cash currency.";
  }
  // Older comparisons could copy one dated forecast to every alternative.
  const selected = readPath(plan.inputs, ["portfolio", "cash", "selected"]);
  const unbound = typeof selected === "string" && (saved.capital_options?.length ?? 0) > 1 &&
    rowsAt(plan.inputs, ["portfolio", "cash", "flows"]).length > 0 &&
    !readPath(plan.inputs, ["portfolio", "cash", "flow_candidate"]) &&
    [saved, ...(saved.capital_options ?? [])].some(row => row.npv_cents != null || row.discounted_schedule?.length);
  if (!hold && !hideSpend && !hideCarrying && !unbound && !hideCredit) return plan;
  const report = structuredClone(plan.report);
  report.status = "hold";
  if (hideCredit && report.sector.finance) {
    const credit = report.sector.finance;
    credit.documented_local_cents = credit.excluded_origin_cents = null;
    for (const row of credit.origins) {
      if (!row.reason && row.reference && repeated.has(row.reference))
        row.reason = "Repeated origin reference. Check each source line and run the scenario again.";
    }
  }
  if (hideCarrying) {
    report.sector.carrying_cents = null;
    report.sector.carrying_hold = "Run the scenario again to calculate carrying cost from owned stock.";
  }
  const p = report.portfolio;
  if (unbound) {
    for (const row of [p, ...(p.capital_options ?? [])]) {
      row.npv_cents = null;
      row.discounted_schedule = [];
      row.dated_candidate_gap = { expected: null, actual: "id" in row ? row.id : selected };
    }
  }
  if (hold) {
    p.cash_hold = hold;
    for (const row of [p, ...(p.capital_options ?? [])]) {
      row.annual_gross_cents = row.annual_outlay_cents = row.annual_net_cents = null;
      row.initial_cents = row.npv_cents = row.payback_years = null;
      row.discounted_schedule = [];
      row.payback_status = "unknown";
    }
    if (p.finance) {
      p.finance.opportunity_cents = null;
      for (const order of p.finance.orders ?? []) order.reason ??= hold;
    }
  }
  if (hideSpend) {
    p.parent_hhi = null;
    for (const group of Object.values(p.exposure ?? {}))
      group.spend = { denominator: null, hhi: null, top: null, shares: {}, unknown_rows: suppliers.length };
    if (p.finance) {
      p.finance.addressable_cents = null;
      if (ambiguous) {
        p.spend_conflicts = [...duplicateSpend];
        for (const line of p.finance.suppliers) {
          if (line.reference && duplicateSpend.has(line.reference))
            line.reason = "Repeated spend reference. Check the source lines and run the scenario again.";
        }
      }
    }
  }
  for (const metric of report.metrics ?? []) {
    if (metric.label === "Simple payback" && hold) metric.reason = hold;
    else if (metric.label === "Parent concentration" && hideSpend)
      metric.reason = ambiguous ? "Repeated spend reference." : "No shared currency.";
    else continue;
    metric.value = metric.denominator = null;
  }
  return { ...plan, report };
}

/** Only the draft gains unanswered fields. Replays retain the exact saved inputs and sheet bytes. */
function blankFields(inputs: Inputs) {
  let draft = inputs;
  function expose(path: Path, values: Inputs) {
    const row = readPath(draft, path);
    if (!row || typeof row !== "object") return;
    for (const [key, value] of Object.entries(values)) {
      if (Object.hasOwn(row, key)) continue;
      if (draft === inputs) draft = structuredClone(inputs);
      (readPath(draft, path) as Inputs)[key] = value;
    }
  }
  return { expose, result: () => draft };
}

export function editableConfirmations(inputs: Inputs): Inputs {
  const { expose, result } = blankFields(inputs);
  const jobs = ["portfolio", "jobs"];
  rowsAt(inputs, jobs).forEach((_, i) => expose([...jobs, i], { qualified: null, material_ready: null }));
  const cash = ["portfolio", "cash"];
  if (readPath(inputs, cash)) expose(["portfolio"], { finance_currency: null });
  const routes = rowsAt(inputs, [...cash, "candidates"]);
  const needsTypes = routes.some(untypedRouteCosts);
  if (needsTypes) expose(cash, { selected: null });
  if (routes.length > 1 && rowsAt(inputs, [...cash, "flows"]).length > 0)
    expose(cash, { flow_candidate: null });
  routes.forEach((route, i) => {
    if (!route.kind && !needsTypes) return;
    const path = [...cash, "candidates", i];
    expose(path, { kind: null, annual_extras: {}, initial_extras: {} });
    expose([...path, "annual_extras"], {
      maintenance: null, staffing: null, energy: null, ramp: null, floor: null, lost_use: null,
    });
    expose([...path, "initial_extras"], {
      installation: null, training: null, working_capital: null, purchase: null,
    });
  });
  const suppliers = ["portfolio", "suppliers"];
  rowsAt(inputs, suppliers).forEach((_, i) => expose([...suppliers, i], { currency: null }));
  expose(["portfolio", "ledger"], { disputed: null, cancelled: null, comparable: null });
  if (inputs.spares) {
    const origins = ["spares", "content", "rows"];
    rowsAt(inputs, origins).forEach((_, i) => expose([...origins, i], { origin: "unknown", reference: null, valid_through: null }));
    const moves = ["spares", "movements"];
    rowsAt(inputs, moves).forEach((_, i) => expose([...moves, i], { confirmed: null }));
    expose(["spares", "cost"], { comparable: null });
    expose(["spares", "source"], { total_cents: null });
  }
  if (inputs.tooling) {
    const uses = ["tooling", "uses"];
    rowsAt(inputs, uses).forEach((row, i) => {
      if (!Object.hasOwn(row, "match") || !Object.hasOwn(row, "approved_fixtures") ||
          (row.match === "id" && !Object.hasOwn(row, "fixture_revision")))
        expose([...uses, i], { match: null, fixture_revision: null, approved_fixtures: [] });
    });
    const invoices = ["tooling", "invoices"];
    if (invoiceRoutes(inputs).length > 1) expose(["tooling"], { invoice_route: null });
    const observations = Object.fromEntries(Object.keys(invoiceObservations).map((key) => [key, null]));
    rowsAt(inputs, invoices).forEach((_, i) =>
      expose([...invoices, i], { disputed: null, cancelled: null, ...observations }),
    );
    if (readPath(inputs, ["tooling", "transfer", "received"])) expose(["tooling", "transfer"], { state: null });
  }
  return result();
}

/** Older stock records can represent an incoming receipt using only a signed quantity. */
export function isReceipt(row: Inputs) {
  return !row.reverses && (row.kind === "receipt" ||
    (row.kind == null && typeof row.quantity === "number" && row.quantity > 0));
}

/** Let a planner fill a missing calendar value without changing historical inputs. */
export function editableCalendar(inputs: Inputs): Inputs {
  const { expose, result } = blankFields(inputs);
  if (inputs.tooling) {
    expose(["tooling", "calendar"], { material_ready: null });
    expose(["tooling", "facility"], { order_day: null, transfer_day: null });
  } else {
    expose(["spares", "calendar"], { site: null });
    rowsAt(inputs, ["spares", "movements"]).forEach((row, index) => {
      if (isReceipt(row))
        expose(["spares", "movements", index], { ordered_day: null, promised_day: null });
    });
  }
  return result();
}

/** Omit unanswered dates on the submitted copy. Zero is a real day. */
export function finishCalendar(draft: Inputs, original?: Inputs) {
  const site = readPath(draft, ["tooling", "facility"]) as Inputs | undefined;
  if (site) {
    if (site.order_day == null) delete site.order_day;
    if (site.transfer_day == null) delete site.transfer_day;
    const { order_day: order, transfer_day: transfer, run_day: run } = site;
    if (typeof run === "number" && typeof order === "number" && order > run)
      return { field: "order_day", message: "The planned order day must be on or before the run day." };
    if (typeof transfer === "number" &&
        ((typeof run === "number" && transfer > run) || (typeof order === "number" && transfer < order)))
      return { field: "transfer_day", message: "Plan the transfer on or after the order and by the run day." };
  }
  rowsAt(draft, ["spares", "movements"]).forEach((row, i) => {
    if (row.ordered_day === null) delete row.ordered_day;
    // A previously recorded explicit null is valid for the promise. Keep its original shape.
    if (row.promised_day === null && readPath(original, ["spares", "movements", i, "promised_day"]) !== null)
      delete row.promised_day;
  });
}

/** Match the values shown to the calculation by identifier. Only the server determines status. */
export function inspectionComparisons(inputs: Inputs, sector: unknown) {
  const checks = (source: string) =>
    new Map(rowsAt(inputs, ["spares", source, "checks"]).map((row) => [row.id, row]));
  const baseline = checks("baseline");
  const evidence = checks("evidence");
  return rowsAt(sector, ["inspection_results"]).map((result) => {
    const ambiguous = result.status === "conflicting records";
    const requirement = ambiguous ? undefined : baseline.get(result.id);
    const observation = ambiguous ? undefined : evidence.get(result.id);
    return {
      id: String(result.id),
      status: String(result.status),
      required: requirement ? requirement.low + " to " + requirement.high + " " + requirement.unit : null,
      observed: observation?.value != null ? observation.value + " " + observation.unit : null,
      method: requirement?.method,
      observedMethod: observation?.method,
      specification: requirement?.specification,
      observedSpecification: observation?.specification,
      reference: observation?.reference,
      reviewer: observation?.reviewer,
      day: observation?.review_day,
    };
  });
}

/** Only update declared fields of this scenario. Preserve every advanced input. */
export function applyEdits<T extends Inputs>(root: T, edits: Change[]): T {
  const result = structuredClone(root);
  for (const [path, value] of edits) {
    const parent = readPath(result, path.slice(0, -1));
    const key = path.at(-1);
    if (!parent || typeof parent !== "object" || key == null || !Object.hasOwn(parent, key)) {
      throw new Error("The scenario changed. Reload it before editing this field.");
    }
    (parent as Record<string, unknown>)[key] = value;
  }
  return result;
}
export function minor(text: string) {
  if (text === "") return null;
  if (!/^\d{1,11}(\.\d{1,2})?$/.test(text))
    throw new Error("Use a nonnegative amount with up to two decimal places.");
  const [whole, part = ""] = text.split(".");
  return Number(whole + part.padEnd(2, "0"));
}
export function fromMinor(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return "";
  const digits = Math.abs(value).toString().padStart(3, "0");
  return (value < 0 ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}
export function moneyOutput(value: unknown, currency = "USD") {
  return exactMoney(fromMinor(value), currency);
}
export function metricText(metric: Metric) {
  if (metric.value == null) return "—";
  if (metric.unit === "day") return "Day " + metric.value;
  if (metric.value === "1" && metric.unit === "pieces") return "1 piece";
  const money = metric.unit.match(/^([A-Z]{3})( per .+)?$/);
  if (money && money[1] !== "HHI") return exactMoney(metric.value, money[1]) + (money[2] ?? "");
  return metric.value + " " + metric.unit;
}

/** Jump to each named use, or the first row of an uncovered size without a named order line. */
export function fixtureChecks(inputs: Inputs, gap: SectorResult["fixture_gap"]) {
  if (!gap) return [];
  const uses = rowsAt(inputs, ["tooling", "uses"]);
  const wanted = new Set(gap.uses);
  const sizes = new Set(gap.sizes);
  for (const use of uses) {
    if (wanted.has(String(use.id))) sizes.delete(String(use.size));
  }
  return uses.flatMap((use, index) => {
    const id = String(use.id);
    const size = String(use.size);
    if (!wanted.has(id) && !sizes.has(size)) return [];
    sizes.delete(size);
    return [{ id, index, size, market: String(use.market), fixture: String(use.fixture) }];
  });
}

export function stationGaps(result: SectorResult) {
  return Object.entries(result.overload_min ?? {}).flatMap(([station, minutes]) => {
    if (minutes === 0) return [];
    const detail = minutes == null
      ? "Confirm job time and free minutes"
      : minutes + (minutes === 1 ? " minute short" : " minutes short");
    return [{ station, detail }];
  });
}

export function shiftCalendar(value: number) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    "Day " +
    (Math.floor(value / 1440) + 1) +
    " · " +
    pad(Math.floor((value % 1440) / 60)) +
    ":" +
    pad(value % 60)
  );
}
export function describeImpact(before: CalendarResult, after: CalendarResult) {
  const changes: string[] = [];
  for (const row of before.assignments) {
    const next = after.assignments.find((t) => t.id === row.id);
    if (next && row.end !== next.end)
      changes.push(
        row.id +
          " finishes " +
          Math.abs(next.end - row.end) +
          " min " +
          (next.end > row.end ? "later." : "earlier."),
      );
    if (!next) {
      const issue = after.unbooked.find((t) => t.id === row.id);
      changes.push(
        issue
          ? row.id + " no longer fits. " + titleCase(issue.reason) + "."
          : row.id + " is outside the new plan.",
      );
    }
  }
  for (const row of before.unbooked) {
    if (after.assignments.some((t) => t.id === row.id)) changes.push(row.id + " now fits.");
  }
  return changes;
}

/** Each job uses setup in its first transfer batch, even if later batches fall in another week. */
export function calendarSlots(result: CalendarResult) {
  return result.assignments.flatMap(job => {
    const batches = job.batches?.length ? job.batches : [job];
    return batches.map(({ start, end }, index) => ({
      id: job.id,
      resources: job.resources,
      start,
      end,
      setup_min: index === 0 ? (job.setup_min ?? 0) : 0,
      batch: batches.length > 1 ? `Batch ${index + 1} of ${batches.length}` : null,
    }));
  });
}

export function calendarWeeks(result: CalendarResult, portfolio?: Inputs) {
  const spans: number[][] = [];
  const add = (start: unknown, end: unknown) => {
    if (typeof start === "number" && typeof end === "number" && end > start)
      spans.push([Math.floor(start / 10080), Math.floor((end - 1) / 10080)]);
  };
  for (const row of calendarSlots(result)) add(row.start, row.end);
  for (const rows of Object.values((portfolio?.calendars ?? {}) as Record<string, number[][]>))
    for (const [a, b] of rows) add(a, b);
  for (const row of rowsAt(portfolio, ["commitments"])) add(row.start, row.end);
  const outage = readPath(portfolio, ["trial", "outage"]) as Inputs | undefined;
  if (outage) add(outage.start, outage.end);
  const weeks: number[] = [];
  let next = 0;
  for (const [lo, hi] of spans.sort((a, b) => a[0] - b[0])) {
    for (next = Math.max(next, lo); next <= hi; next++) weeks.push(next);
  }
  return weeks;
}

export function nextException(savedVersion = 0) {
  return { version: savedVersion + 1, apply_to: savedVersion + 1 };
}

export function applyWindow(draft: Inputs, fields: FormData) {
  const mode = fields.get("window_mode");
  if (!mode) return;
  const resource = String(fields.get("window_resource"));
  const shifts = readPath(draft, ["portfolio", "calendars", resource]);
  if (!Array.isArray(shifts)) throw new Error("Choose a resource from the schedule.");
  const plan = draft.portfolio as Inputs;
  const reservations = rowsAt(plan, ["commitments"]);
  if (mode === "release" || mode === "close") {
    const field = fields.get("window_index");
    const index = field ? Number(field) : -1;
    if (mode === "release") {
      if (reservations[index]?.resource !== resource)
        throw new Error("Choose a reservation for this resource.");
      reservations.splice(index, 1);
      plan.commitments = reservations;
    } else {
      if (!shifts[index]) throw new Error("Choose a shift for this resource.");
      shifts.splice(index, 1);
    }
    return;
  }
  const start = Number(fields.get("window_start") || NaN);
  const end = Number(fields.get("window_end") || NaN);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > 100000000)
    throw new Error("Use whole minutes. The interval must end after it starts.");
  if (mode === "reserve") plan.commitments = [...reservations, { resource, start, end }];
  else if (mode === "shift") shifts.push([start, end]);
  else throw new Error("Choose a calendar change.");
}

export function postingHistory(inputs: Inputs, changes: NonNullable<Simulation["posting_trace"]>["changes"]) {
  const current = new Map(
    rowsAt(inputs, ["portfolio", "ledger", "lines"]).map((row) => [String(row.order), String(row.currency)]),
  );
  const prior = new Map(
    changes.filter((row) => row.field === "currency").map((row) => [row.order, String(row.before)]),
  );
  return changes.map((row) => {
    if (!row.field.endsWith("_cents")) return row;
    const currency = current.get(row.order) ?? "";
    return {
      ...row,
      field: row.field.slice(0, -6),
      before: moneyOutput(row.before, prior.get(row.order) ?? currency),
      after: moneyOutput(row.after, currency),
    };
  });
}

const fieldText = (fields: FormData, name: string) => String(fields.get(name) ?? "").trim();
export function addStockMovement(draft: Inputs, fields: FormData) {
  const kind = fieldText(fields, "stock_kind");
  if (!kind) return;
  const stock = draft.spares as Inputs;
  const events = rowsAt(stock, ["movements"]);
  const id = fieldText(fields, "stock_ref");
  if (!id || events.some((row) => row.id === id))
    throw new Error("Choose a movement ID that is not already in use.");
  const day = Number(fieldText(fields, "stock_day") || NaN);
  const confirmed = fieldText(fields, "stock_confirmed");
  if (confirmed !== "yes" && confirmed !== "no") throw new Error("Choose whether the movement is confirmed.");
  const event: Inputs = { id, day, kind, confirmed: confirmed === "yes", location: readPath(stock, ["stock", "location"]) };
  if (kind === "reversal") {
    const target = events.find((row) => row.id === fieldText(fields, "stock_reverse"));
    if (!target || target.reverses) throw new Error("Choose an original stock movement to reverse.");
    event.reverses = target.id;
    event.quantity = -Number(target.quantity);
  } else {
    const units = Number(fieldText(fields, "stock_units"));
    if (!Number.isInteger(units) || units <= 0) throw new Error("Enter a positive number of pieces.");
    event.quantity = kind === "receipt" || kind === "return" ? units : -units;
    const hold = fieldText(fields, "stock_hold");
    if (kind === "issue" && hold) event.consumes = hold;
    if (kind === "receipt") {
      const ordered = fieldText(fields, "stock_ordered");
      const promised = fieldText(fields, "stock_promised");
      if (ordered) event.ordered_day = Number(ordered);
      if (promised) event.promised_day = Number(promised);
    }
  }
  stock.movements = [...events, event];
}

export function editOccurrence(draft: Inputs, fields: FormData) {
  const action = fieldText(fields, "part_action");
  if (!action) return;
  const board = draft.portfolio as Inputs;
  const rows = rowsAt(board, ["occurrences"]);
  const id = fieldText(fields, "part_ref");
  if (action === "remove") {
    if (!rows.some((row) => row.id === id)) throw new Error("Choose an existing occurrence.");
    board.occurrences = rows.filter((row) => row.id !== id);
    return;
  }
  const child = fieldText(fields, "part_child");
  const parent = fieldText(fields, "part_parent");
  if (!id || rows.some((row) => row.id === id)) throw new Error("Choose a new occurrence ID.");
  if (
    !parent ||
    (!rows.some((row) => row.parent === child) && !rowsAt(board, ["parts"]).some((row) => row.id === child))
  )
    throw new Error("Choose an existing component or assembly and enter its parent.");
  board.occurrences = [...rows, { id, child, parent }];
}
