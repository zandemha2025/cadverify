import { titleCase } from "./domain.ts";
import {
  invoiceObservations,
  invoiceRoutes,
  minor,
  readPath,
  rowsAt,
  untypedRouteCosts,
  type Change,
  type Inputs,
  type Path,
} from "./simulation.ts";

export type Kind = "count" | "integer" | "amount" | "text" | "choice" | "boolean";
export type Control = { path: Path; label: string; kind: Kind; allowUnknown: boolean; options?: string[] };
export type Group = { label: string; hint?: string; pageSize?: number; fields: Control[] };
type Add = (path: Path, label: string, kind?: Kind, allowUnknown?: boolean, options?: string[]) => void;
type GroupBuilder = (label: string, hint?: string, pageSize?: number) => Add;

export function exercises(inputs: Inputs, group: GroupBuilder) {
  const stockCurrency = String(readPath(inputs, ["spares", "cost", "currency"]) ?? "");
  portfolioFields(inputs, group, stockCurrency);
  if (inputs.spares) {
    const scope = group(
      "Scope and stock policy",
      "The inventory comparison stays on hold when the drawing, duty or lot does not match.",
    );
    scope(["spares", "scope", "duty"], "Service duty", "text", true);
    scope(["spares", "scope", "criticality"], "Trial criticality", "choice", true, [
      "noncritical",
      "critical",
    ]);
    const usage = group(
      "Part usage references",
      "A linked record must match the program, occurrence, variant, drawing, site, part, duty and geometry.",
    );
    rowsAt(inputs, ["spares", "usages"]).forEach((_, i) => {
      for (const key of [
        "part",
        "site",
        "program",
        "occurrence",
        "variant",
        "equipment",
        "revision",
        "geometry",
        "duty",
        "criticality",
        "match",
      ])
        usage(
          ["spares", "usages", i, key],
          "Use " + (i + 1) + " · " + titleCase(key),
          key === "match" ? "choice" : "text",
          ["program", "occurrence", "variant", "equipment", "criticality"].includes(key),
          key === "match" ? ["id", "filename", "missing"] : undefined,
        );
    });
    scope(["spares", "baseline", "drawing"], "Drawing revision", "text");
    scope(["spares", "baseline", "tolerance_um"], "Drawing tolerance · µm", "count", true);
    scope(["spares", "baseline", "bom"], "Bill of materials revision", "text", true);
    scope(["spares", "baseline", "instructions"], "Work instructions revision", "text", true);
    scope(["spares", "baseline", "inspection"], "Inspection plan revision", "text", true);
    scope(["spares", "baseline", "specification"], "Required specification and edition", "text", true);
    scope(["spares", "baseline", "lot"], "Drawing lot", "text", true);
    scope(["spares", "baseline", "grade"], "Material grade", "text", true);
    scope(["spares", "baseline", "form"], "Material form", "text", true);
    scope(["spares", "baseline", "prepared_by"], "Baseline prepared by", "text", true);
    scope(["spares", "evidence", "lot"], "Inspection lot", "text");
    scope(["spares", "evidence", "expires"], "Lot evidence through day");
    scope(["spares", "release_day"], "Proposed release day");
    scope(["spares", "outage_site"], "Unavailable facility", "text", true);
    scope(["spares", "stock", "unit_value_cents"], "Unit carrying basis · " + stockCurrency, "amount", true);
    scope(["spares", "stock", "minimum"], "Service floor in pieces");
    scope(["spares", "stock", "horizon_day"], "Inventory horizon day");
    scope(["spares", "calendar", "material_ready"], "Material available at minute", "count", true);
    rowsAt(inputs, ["spares", "evidence", "checks"]).forEach((r, i) => {
      scope(["spares", "evidence", "checks", i, "value"], "Measured " + r.id + " · " + r.unit, "integer");
      scope(["spares", "evidence", "checks", i, "review_day"], "Review of " + r.id + " · day");
      scope(["spares", "evidence", "checks", i, "disposition"], "Disposition of " + r.id, "choice", false, [
        "accepted",
        "rejected",
        "deviation",
      ]);
    });
    const routes = group("Supply routes", "Compare one route at a time for the same quantity and currency.");
    rowsAt(inputs, ["spares", "alternatives"]).forEach((row, i) => {
      const prefix = titleCase(String(row.route)) + " · ";
      routes(
        ["spares", "alternatives", i, "unit_cents"],
        prefix + "price per piece · " + row.currency,
        "amount",
        true,
      );
      routes(["spares", "alternatives", i, "valid_through"], prefix + "valid through day");
      routes(
        ["spares", "alternatives", i, "freight_cents"],
        prefix + "freight · " + row.currency,
        "amount",
        true,
      );
    });
    const origin = group(
      "Origin documents",
      "Use a separate record and line number for each amount. A reseller address alone cannot establish origin. Leave unknown amounts and dates blank.",
    );
    origin(["spares", "content", "total_cents"], "Declared spend · " + stockCurrency, "amount", true);
    rowsAt(inputs, ["spares", "content", "rows"]).forEach((row, i) => {
      const line = "Component " + (i + 1) + " · ";
      origin(["spares", "content", "rows", i, "amount"], line + "amount · " + stockCurrency, "amount", true);
      origin(["spares", "content", "rows", i, "origin"], line + "origin", "choice", false, [
        "local",
        "imported",
        "unknown",
      ]);
      origin(["spares", "content", "rows", i, "reference"], line + "origin reference", "text", true);
      origin(["spares", "content", "rows", i, "valid_through"], line + "origin valid through day", "count", true);
    });
  }
  if (inputs.tooling) {
    const links = group(
      "Fixture and affected uses",
      "Change the trial revision to find the styles and sizes that need another look.",
    );
    links(["tooling", "tool", "revision"], "Fixture revision", "text");
    const assignments = group(
      "Fixture assignments",
      "Check both sides of each ordered pair against the fixture record. Keep other sizes and markets on their own fixtures.",
    );
    const references = group("Tool and geometry references");
    references(["tooling", "tool", "serial"], "Tool serial number", "text");
    references(["tooling", "tool", "site"], "Current tool site", "text");
    references(["tooling", "tool", "fixture"], "Fixture ID", "text", true);
    rowsAt(inputs, ["tooling", "uses"]).forEach((row, i) => {
      const id = String(row.id) + " · ";
      assignments(["tooling", "uses", i, "fixture"], id + "fixture ID", "text");
      links(["tooling", "uses", i, "revision"], id + "revision", "text");
      links(["tooling", "uses", i, "style"], id + "style", "text");
      links(["tooling", "uses", i, "market"], id + "market", "text");
      references(["tooling", "uses", i, "season"], id + "season", "text");
      references(["tooling", "uses", i, "mesh"], id + "geometry reference", "text");
      references(["tooling", "uses", i, "match"], id + "reference match", "choice", false, ["id", "filename", "missing"]);
      references(["tooling", "uses", i, "fixture_revision"], id + "fixture revision", "text", true);
      links(["tooling", "uses", i, "side"], id + "side", "choice", false, ["L", "R"]);
    });
    const ramp = group(
      "Weekly ramp",
      "Each due week needs enough accepted pairs by then. Later production cannot fill an earlier gap.",
    );
    rowsAt(inputs, ["tooling", "demand"]).forEach((row, i) => {
      ramp(["tooling", "demand", i, "week"], "Due week · " + row.id);
      ramp(["tooling", "demand", i, "quantity"], "Week " + row.week + " · demand " + row.id);
    });
    rowsAt(inputs, ["tooling", "ramp"]).forEach((row, i) => {
      for (const field of [
        "available_minutes",
        "starts_per_hour",
        "starts",
        "first_pass_bps",
        "rework",
        "recovered",
        "scrap",
        "left",
        "right",
      ])
        ramp(["tooling", "ramp", i, field], "Week " + row.week + " · " + titleCase(field));
    });
    const production = group(
      "Production calendar",
      "Every required resource must be available over the same interval.",
    );
    production(["tooling", "calendar", "material_ready"], "Production material ready minute", "count", true);
    production(["tooling", "calendar", "due"], "Launch deadline minute");
    production(["tooling", "calendar", "freight_min"], "Transit minutes");
    const windows = readPath(inputs, ["tooling", "calendar", "calendars"]) as
      | Record<string, number[][]>
      | undefined;
    for (const [resource, shifts] of Object.entries(windows ?? {})) {
      shifts.forEach((_, i) => {
        for (const [pos, label] of ["start", "end"].entries()) {
          production(
            ["tooling", "calendar", "calendars", resource, i, pos],
            resource + " shift " + (i + 1) + " " + label,
          );
        }
      });
    }
    const bid = group(
      "Bid and transfer",
      "Rate day and bid validity must cover the run. The model keeps each cost once.",
    );
    bid(
      ["tooling", "bid", "amount_cents"],
      "Bid amount · " + String(readPath(inputs, ["tooling", "bid", "currency"])),
      "amount",
      true,
    );
    bid(["tooling", "bid", "valid_until"], "Bid valid through day");
    bid(["tooling", "bid", "fx", "valid_until"], "Exchange rate valid through day");
    bid(["tooling", "bid", "fx", "numerator"], "Exchange rate numerator");
    bid(["tooling", "bid", "fx", "denominator"], "Exchange rate denominator");
    bid(["tooling", "transfer", "installed_day"], "Installation day");
    bid(["tooling", "transfer", "reviewed_insert"], "Reviewed insert revision", "text", true);
    bid(["tooling", "transfer", "inspection"], "Transfer inspection", "choice", true, ["pass", "fail"]);
    const actual = group(
      "Invoice reconciliation",
      "An exact repeat counts once. A conflicting duplicate stays out of the comparison.",
    );
    const routes = invoiceRoutes(inputs);
    if (routes.length > 1)
      actual(["tooling", "invoice_route"], "Invoice comparison route", "choice", true, routes);
    const invoice = group("Invoice status");
    const observations = group(
      "Invoice observations",
      "Leave missing counts and days blank. Enter zero only when the record confirms it.",
      3 * Object.keys(invoiceObservations).length,
    );
    rowsAt(inputs, ["tooling", "invoices"]).forEach((row, i) => {
      const id = "Row " + (i + 1) + " · " + row.id + " · ";
      invoice(["tooling", "invoices", i, "disputed"], id + "disputed", "boolean");
      invoice(["tooling", "invoices", i, "cancelled"], id + "cancelled", "boolean");
      actual(["tooling", "invoices", i, "revision"], id + "revision", "text");
      actual(["tooling", "invoices", i, "cents"], id + row.currency, "amount", true);
      actual(["tooling", "invoices", i, "accepted"], id + "Accepted");
      for (const [field, label] of Object.entries(invoiceObservations))
        observations(["tooling", "invoices", i, field], id + label, "count", true);
    });
    const trial = group(
      "Process evidence",
      "Changing a trial measurement cannot qualify an unsupported process.",
    );
    for (const field of ["density_kg_m3", "change_bps", "cavities", "scrap", "rework", "supporting_runs"])
      trial(
        ["tooling", "process_trial", field],
        titleCase(field),
        field === "change_bps" ? "integer" : "count",
      );
    trial(["tooling", "process_trial", "inspection"], "Trial inspection", "choice", true, ["pass", "fail"]);
  }
}

export function moneyFields(inputs: Inputs, add: Add) {
  add(["portfolio", "outage_site"], "Unavailable supplier site", "text", true);
  add(["portfolio", "review_day"], "Supplier review day");
  add(["portfolio", "ledger", "baseline_ref"], "Baseline record", "text", true);
  add(["portfolio", "ledger", "baseline_day"], "Baseline frozen day", "count", true);
  add(["portfolio", "ledger", "action_day"], "Decision day", "count", true);
  add(
    ["portfolio", "ledger", "expected_actual_cents"],
    "Finance control total · " + String(readPath(inputs, ["portfolio", "ledger", "currency"])),
    "amount",
    true,
  );
  rowsAt(inputs, ["portfolio", "suppliers"]).forEach((r, i) => {
    const id = String(r.id) + " · ";
    add(["portfolio", "suppliers", i, "spend"], id + "spend · " + (r.currency ?? "currency unknown"), "amount", true);
    add(["portfolio", "suppliers", i, "currency"], id + "spend currency", "text", true);
    add(["portfolio", "suppliers", i, "reference"], id + "spend reference", "text", true);
    add(["portfolio", "suppliers", i, "expires"], id + "valid through day");
    add(["portfolio", "suppliers", i, "subcontractor"], id + "subcontractor", "text", true);
  });
}

export function formValue(kind: Kind, value: string) {
  if (!value) return null;
  if (kind === "amount") return minor(value);
  if (kind === "boolean") return value === "true";
  return kind === "text" || kind === "choice" ? value : Number(value);
}

export function fieldEdits(
  groups: Group[],
  inputs: Inputs,
  data: FormData,
  reveal: (group: number, field: number) => void,
): Change[] {
  const edits: Change[] = [];
  groups.forEach((group, g) =>
    group.fields.forEach(({ path, kind, allowUnknown }, i) => {
      const raw = data.get("plan_" + g + "_" + i);
      const previous = readPath(inputs, path);
      // Unvisited pages have no form controls. Keep existing values, but ask for missing answers.
      if (raw == null && (allowUnknown || previous != null)) return;
      const value = formValue(kind, String(raw ?? "").trim());
      if (!allowUnknown && value == null) {
        reveal(g, i);
        throw new Error("Answer the highlighted field before running this scenario.");
      }
      if (value !== previous) edits.push([path, value]);
    }),
  );
  return edits;
}

function portfolioFields(inputs: Inputs, group: GroupBuilder, stockCurrency: string) {
  const cash = group(
    "Investment assumptions",
    "Compare one route at a time. Only the selected route contributes orders to the total.",
  );
  const routes = rowsAt(inputs, ["portfolio", "cash", "candidates"]);
  const currency = String(readPath(inputs, ["portfolio", "finance_currency"]) ?? "currency unknown");
  const needsTypes = routes.some(untypedRouteCosts);
  if (readPath(inputs, ["portfolio", "cash"]))
    cash(["portfolio", "finance_currency"], "Cash currency · three-letter code", "text", true);
  cash(
    ["portfolio", "cash", "selected"],
    "Active investment route",
    "choice",
    false,
    routes.map((r) => String(r.id)),
  );
  cash(["portfolio", "cash", "start_day"], "Earliest operating day");
  cash(["portfolio", "cash", "discount_bps"], "Discount in basis points", "count", true);
  cash(["portfolio", "cash", "horizon_years"], "Annual cash flows in years");
  const flows = rowsAt(inputs, ["portfolio", "cash", "flows"]);
  if (flows.length) {
    const scope = readPath(inputs, ["portfolio", "cash", "flow_orders"]);
    const dated = group(
      "Dated cash estimate",
      Array.isArray(scope)
        ? "Use the amounts for this route and these orders. Enter outflows as negative amounts."
        : "The estimate covers all orders with an annual benefit. Check the route and amounts together. For fewer orders, set flow_orders under Edit all inputs.",
    );
    dated(["portfolio", "cash", "flow_candidate"], "Route covered by this estimate", "choice", true,
      routes.map((r) => String(r.id)));
    if (Array.isArray(scope))
      scope.forEach((_, i) => dated(["portfolio", "cash", "flow_orders", i], "Covered order " + (i + 1), "text"));
    flows.forEach((_, i) => {
      const path = ["portfolio", "cash", "flows", i];
      dated([...path, "day"], "Cash flow " + (i + 1) + " · day");
      dated([...path, "cents"], "Cash flow " + (i + 1) + " · signed minor units", "integer");
    });
  }
  for (const key of Object.keys(
    (readPath(inputs, ["portfolio", "cash", "annual_benefit_cents"]) as Inputs) ?? {},
  ))
    cash(
      ["portfolio", "cash", "annual_benefit_cents", key],
      key + " · annual benefit · " + currency,
      "amount",
      true,
    );
  routes.forEach((route, i) => {
    const root = ["portfolio", "cash", "candidates", i];
    const prefix = String(route.id) + " · ";
    cash([...root, "qualified"], prefix + "qualified in this exercise", "boolean");
    cash([...root, "ready_day"], prefix + "ready day");
    if (needsTypes)
      cash([...root, "kind"], prefix + "route type", "choice", false, [
        "overtime", "outsource", "alternate", "acquisition",
      ]);
    if (!route.kind && !untypedRouteCosts(route)) return;
    const costs = group(
      titleCase(String(route.kind ?? "investment")) + " costs · " + route.id,
      "Operating costs repeat annually. Installation, purchase, training and working capital occur once.",
    );
    for (const phase of ["annual_extras", "initial_extras"])
      for (const name of Object.keys((route[phase] as Inputs) ?? {}))
        costs([...root, phase, name], prefix + titleCase(name) + " · " + currency, "amount", true);
  });
  const policy = group(
    "Replenishment and interruption",
    "Test lead times independently. A downtime amount requires a shortage, a stop confirmed by the owner and no backup asset.",
  );
  const stock = ["spares", "stock"];
  for (const [key, label] of [
    ["quarantined", "Quarantined pieces"],
    ["expiry_day", "Shelf-life end day"],
    ["expired_units", "Expiring pieces"],
    ["carrying_bps", "Annual carrying basis points"],
    ["reorder_point", "Reorder point"],
    ["minimum_lot", "Minimum lot"],
    ["lost_hours", "Lost hours"],
  ])
    policy(
      [...stock, key],
      label,
      "count",
      ["expiry_day", "carrying_bps", "reorder_point", "lost_hours"].includes(key),
    );
  const delays = readPath(inputs, [...stock, "lead_days"]);
  if (Array.isArray(delays))
    delays.forEach((_, i) => policy([...stock, "lead_days", i], "Lead time " + (i + 1) + " in days"));
  policy([...stock, "expedite_cents"], "Expedited freight · " + stockCurrency, "amount", true);
  policy([...stock, "loss_per_hour_cents"], "Loss per hour · " + stockCurrency, "amount", true);
  policy([...stock, "stops_work"], "Shortage stops work", "boolean");
  policy([...stock, "redundant"], "Backup asset available", "boolean", true);
  policy([...stock, "owner_review"], "Owner review reference", "text", true);
  policy([...stock, "service_test"], "Service test", "choice", true, ["pass", "fail"]);
  const supplier = group(
    "Supplier dependencies",
    "A shared physical resource or subcontractor contributes capacity once.",
  );
  rowsAt(inputs, ["portfolio", "suppliers"]).forEach((r, i) => {
    const root = ["portfolio", "suppliers", i];
    for (const [key, label] of [
      ["site", "site"],
      ["region", "region"],
      ["operation", "operation"],
      ["resource", "physical resource"],
    ])
      supplier([...root, key], r.id + " · " + label, "text", ["region", "resource"].includes(key));
    supplier([...root, "demand"], r.id + " · required units", "count", true);
    supplier([...root, "recovery_days"], r.id + " · recovery days", "count", true);
    supplier([...root, "status"], r.id + " · facility status", "choice", false, [
      "active",
      "suspended",
      "unknown",
    ]);
  });
  const parts = rowsAt(inputs, ["portfolio", "parts"]);
  const family = group(
    "Family comparison",
    "Match geometry and dimensions before comparing requirements. Only the design owner can release a change.",
  );
  family(
    ["portfolio", "family_anchor"],
    "Find parts matching",
    "choice",
    false,
    parts.map((p) => String(p.id)),
  );
  for (const key of Object.keys((readPath(inputs, ["portfolio", "family_cost"]) as Inputs) ?? {}))
    family(["portfolio", "family_cost", key], titleCase(key) + " · " + currency, "amount", true);
  parts.forEach((part, i) => {
    const add = group("Compare part · " + part.id);
    for (const field of Object.keys(part).filter((k) => k !== "id"))
      add(
        ["portfolio", "parts", i, field],
        part.id + " · " + titleCase(field),
        "text",
        !["geometry", "material", "hand", "revision"].includes(field),
      );
  });
  const ledger = ["portfolio", "ledger"];
  const control = group(
    "Posting controls",
    "Use a new baseline reference when changing frozen terms. Shared charges use each order’s weight.",
  );
  const unit = String(readPath(inputs, [...ledger, "currency"]) ?? "");
  control([...ledger, "terms"], "Baseline terms", "text");
  for (const key of ["disputed", "cancelled", "comparable"])
    control([...ledger, key], titleCase(key) + " order", "boolean");
  for (const key of ["identified", "committed"])
    control([...ledger, key + "_cents"], titleCase(key) + " amount · " + unit, "amount", true);
  rowsAt(inputs, [...ledger, "charges"]).forEach((row, i) =>
    control([...ledger, "charges", i, "amount"], row.id + " · shared charge · " + unit, "amount"),
  );
  const postings = rowsAt(inputs, [...ledger, "lines"]);
  const many =
    postings.length > 4
      ? group(
          "Order postings",
          "Select the order to reconcile. Changes to other orders remain in your draft.",
          10,
        )
      : null;
  postings.forEach((row, i) => {
    const prefix = row.order + " · ";
    const line =
      many ??
      group(
        "Posting · " + row.order,
        "Reconcile the posted amount after credit and shared charges. Opposite errors on another order cannot offset this one.",
      );
    const root = [...ledger, "lines", i];
    for (const key of ["reference", "terms", "period", "currency"])
      line([...root, key], prefix + key, "text");
    for (const key of ["units", "returned"]) line([...root, key], prefix + key);
    for (const key of ["invoice", "credit", "posted"])
      line([...root, key + "_cents"], prefix + key + " · " + row.currency, "amount", key === "posted");
    line([...ledger, "allocation", String(row.order)], prefix + "allocation weight");
  });
}
