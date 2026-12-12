import { titleCase } from "./domain.ts";
import { readPath, rowsAt, type Inputs, type Path } from "./simulation.ts";

export type Kind = "count" | "integer" | "amount" | "text" | "choice";
export type Control = { path: Path; label: string; kind: Kind; allowUnknown: boolean; options?: string[] };
export type Group = { label: string; hint?: string; fields: Control[] };
type Add = (path: Path, label: string, kind?: Kind, allowUnknown?: boolean, options?: string[]) => void;
type GroupBuilder = (label: string, hint?: string) => Add;

export function exercises(inputs: Inputs, group: GroupBuilder) {
  if (inputs.spares) {
    const scope = group(
      "Scope and stock policy",
      "The inventory comparison stays on hold when the drawing, duty or lot does not match.",
    );
    scope(["spares", "scope", "duty"], "Service duty", "text", true);
    scope(["spares", "baseline", "drawing"], "Drawing revision", "text");
    scope(["spares", "evidence", "lot"], "Inspection lot", "text");
    scope(["spares", "evidence", "expires"], "Lot evidence through day");
    scope(["spares", "release_day"], "Proposed release day");
    scope(["spares", "outage_site"], "Unavailable facility", "text", true);
    scope(["spares", "stock", "unit_value_cents"], "Unit carrying basis · USD", "amount", true);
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
      "A reseller address alone cannot establish where a component was made.",
    );
    rowsAt(inputs, ["spares", "content", "rows"]).forEach((row, i) => {
      const line = "Component " + (i + 1) + " · ";
      origin(["spares", "content", "rows", i, "origin"], line + "origin", "choice", false, [
        "local",
        "imported",
        "unknown",
      ]);
      origin(["spares", "content", "rows", i, "reference"], line + "origin reference", "text", true);
    });
  }
  if (inputs.tooling) {
    const links = group(
      "Fixture and affected uses",
      "Change the trial revision to find the styles and sizes that need another look.",
    );
    links(["tooling", "tool", "revision"], "Fixture revision", "text");
    rowsAt(inputs, ["tooling", "uses"]).forEach((row, i) => {
      const id = String(row.id) + " · ";
      links(["tooling", "uses", i, "revision"], id + "revision", "text");
      links(["tooling", "uses", i, "style"], id + "style", "text");
      links(["tooling", "uses", i, "market"], id + "market", "text");
      links(["tooling", "uses", i, "side"], id + "side", "choice", false, ["L", "R"]);
    });
    const ramp = group(
      "Weekly ramp",
      "Good pairs need both sides. Set the line limit and actual counts separately.",
    );
    rowsAt(inputs, ["tooling", "demand"]).forEach((row, i) => {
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
    );
    bid(["tooling", "bid", "valid_until"], "Bid valid through day");
    bid(["tooling", "bid", "fx", "valid_until"], "Exchange rate valid through day");
    bid(["tooling", "bid", "fx", "numerator"], "Exchange rate numerator");
    bid(["tooling", "bid", "fx", "denominator"], "Exchange rate denominator");
    bid(["tooling", "transfer", "installed_day"], "Installation day");
    bid(["tooling", "transfer", "inspection"], "Transfer inspection", "choice", true, ["pass", "fail"]);
    const actual = group(
      "Invoice reconciliation",
      "An exact repeat counts once. A conflicting duplicate stays out of the comparison.",
    );
    rowsAt(inputs, ["tooling", "invoices"]).forEach((row, i) => {
      const id = "Row " + (i + 1) + " · " + row.id + " · ";
      actual(["tooling", "invoices", i, "revision"], id + "revision", "text");
      actual(["tooling", "invoices", i, "cents"], id + row.currency, "amount");
      for (const field of ["accepted", "rejected_left", "rejected_right", "downtime_min"])
        actual(["tooling", "invoices", i, field], id + titleCase(field));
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
    add(["portfolio", "suppliers", i, "spend"], id + "spend · " + r.currency, "amount", true);
    add(["portfolio", "suppliers", i, "currency"], id + "spend currency", "text", true);
    add(["portfolio", "suppliers", i, "reference"], id + "spend reference", "text", true);
    add(["portfolio", "suppliers", i, "expires"], id + "valid through day");
    add(["portfolio", "suppliers", i, "subcontractor"], id + "subcontractor", "text", true);
  });
}
