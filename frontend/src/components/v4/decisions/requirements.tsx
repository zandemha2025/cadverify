"use client";

import { useState, type FormEvent } from "react";
import { PROCESS_NAME } from "../process-names";
import { CERTIFICATIONS, FINISHES, HEAT_TREATMENTS, INSPECTIONS, normalizeSpecs } from "../part/specs";
import { Back, Field, Problem, Save, ScreenTitle, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { demandSummary } from "./batch";
import { components, titleCase, validHash, worksheet, type Member, type Requirements, type Usage } from "./domain";

type Impact = {
  controlled: boolean;
  analyses: number;
  decisions: number;
  active_links: number;
  affected_batches: number;
  warning: string;
};
type RecordChoice = { id: string; mesh_hash?: string; filename: string };
type Created = (row: Usage) => void;
const processOptions: Record<string, string> = { ...PROCESS_NAME, weldment_fab: "Weldment fabrication" };
const materials = ["aluminum", "steel", "stainless", "titanium", "polymer"];
const categories = [
  ["finishes", "Finishes", FINISHES],
  ["heat_treatments", "Heat treatment", HEAT_TREATMENTS],
  ["inspection", "Inspection", INSPECTIONS],
  ["certifications", "Certificates", CERTIFICATIONS],
] as const;
const get = (fields: FormData, k: string) => String(fields.get(k) ?? "").trim();
const integer = (fields: FormData, k: string) => (get(fields, k) ? Number(get(fields, k)) : null);

function readRequirements(fields: FormData, hash: string, original: Requirements = {}) {
  const specs = { ...normalizeSpecs(original.part_specs) };
  for (const [key, , options] of categories) {
    const extra = specs[key]?.filter((v) => !options.some(([id]) => id === v)) ?? [];
    specs[key] = [...fields.getAll(key).map(String), ...extra];
  }
  const quantity = integer(fields, "quantity");
  const price = integer(fields, "price");
  const process = get(fields, "process");
  return {
    quantity,
    quality: fields.has("require_inspection")
      ? { lot: get(fields, "inspection_lot"), specification: get(fields, "inspection_specification") }
      : null,
    process: process || null,
    annual_volume: integer(fields, "annual_volume"),
    demand_year: integer(fields, "demand_year"),
    bom_roots_per_year: integer(fields, "bom_roots_per_year"),
    units_per_parent: integer(fields, "units_per_parent"),
    parent_assembly: get(fields, "parent_assembly") || null,
    material: get(fields, "material") || null,
    grade: get(fields, "grade") || null,
    tolerance_class: get(fields, "tolerance_class") || null,
    due_date: get(fields, "due_date") || null,
    demand_basis: get(fields, "demand_basis") || null,
    source_revision: get(fields, "source_revision") || null,
    sensitivity: get(fields, "sensitivity") || null,
    part_specs: normalizeSpecs(specs),
    ...(original.buy_price?.usd_each === price ? {} : { buy_price: price == null ? null : { usd_each: price } }),
    ...(fields.has("assignee") ? { assignee: integer(fields, "assignee") } : {}),
    fabrication:
      process === "weldment_fab"
        ? {
            assembly_sha256: hash,
            lot: quantity,
            shop_process: get(fields, "shop_process"),
            inspection: get(fields, "inspection_plan"),
            breakdown_sha256: get(fields, "breakdown"),
            breakdown: Object.fromEntries(components.map((k) => [k, get(fields, "cost_" + k)])),
          }
        : null,
  };
}

function Fabrication({ source }: { source: Requirements["fabrication"] }) {
  const [numbers, set] = useState(source?.breakdown ?? {});
  const [checked, accept] = useState<{ hash: string; total: string; source: typeof numbers } | null>(null);
  const [issue, report] = useState("");
  async function verify() {
    const result = await worksheet(numbers);
    if (result) {
      accept({ ...result, source: numbers });
      report("");
    } else report("Enter all eight USD amounts, up to six decimal places. Only finishing and overhead can be zero.");
  }
  const receipt = checked?.source === numbers ? checked : null;
  return (
    <fieldset>
      <legend>Fabrication worksheet</legend>
      <p>
        Use metric steel assemblies with a declared grade. Enter USD per complete assembly. Allocate lot charges once
        before entering them here.
      </p>
      <div className="desk-grid">
        <Field label="Fabrication process">
          <input name="shop_process" defaultValue={source?.shop_process} required maxLength={160} />
        </Field>
        <Field label="Inspection plan">
          <input name="inspection_plan" defaultValue={source?.inspection} required maxLength={160} />
        </Field>
        {components.map((k) => (
          <Field label={titleCase(k) + " (USD)"} key={k}>
            <input
              name={"cost_" + k}
              required
              inputMode="decimal"
              maxLength={17}
              value={numbers[k] ?? ""}
              onChange={(e) => {
                set({ ...numbers, [k]: e.target.value });
                report("");
              }}
            />
          </Field>
        ))}
      </div>
      <div className="desk-actions">
        <button type="button" className="btn" onClick={verify}>
          Check worksheet
        </button>
      </div>
      {issue && (
        <p className="desk-problem" role="alert">
          {issue}
        </p>
      )}
      {receipt && (
        <div className="desk-note" role="status">
          <b>Declared total · USD {receipt.total} per assembly</b>
          <span>
            Worksheet SHA-256 <code>{receipt.hash}</code>
          </span>
          <input name="breakdown" type="hidden" value={receipt.hash} />
        </div>
      )}
      <label className="desk-check">
        <input
          key={receipt?.hash || "pending"}
          type="checkbox"
          required
          checked={receipt ? undefined : false}
          onChange={(e) => {
            if (!receipt) {
              e.preventDefault();
              report("Check the worksheet before confirming.");
            }
          }}
        />
        I checked the total against the source worksheet.
      </label>
    </fieldset>
  );
}

function Demand({ value }: { value: Requirements }) {
  const [basis, choose] = useState(value.demand_basis ?? "");
  const [year, setYear] = useState(value.demand_year?.toString() ?? "");
  const [direct, setDirect] = useState(value.annual_volume?.toString() ?? "");
  const [roots, setRoots] = useState(value.bom_roots_per_year?.toString() ?? "");
  const [parent, setParent] = useState(value.parent_assembly ?? "");
  const [units, setUnits] = useState(value.units_per_parent?.toString() ?? "");
  const assembly = basis === "bom";
  const total = demandSummary({
    demand_basis: basis,
    demand_year: Number(year),
    units_per_parent: Number(units),
    parent_assembly: parent,
    ...(assembly ? { bom_roots_per_year: Number(roots) } : { annual_volume: Number(direct) }),
  });
  return (
    <>
      <Field label="Demand basis">
        <select name="demand_basis" value={basis} onChange={(e) => choose(e.target.value)}>
          <option value="">Unspecified</option>
          <option value="flat">Direct demand</option>
          <option value="bom">Assembly demand (BOM)</option>
          <option value="repair">Repair</option>
          <option value="replacement">Replacement</option>
        </select>
      </Field>
      <Field label="Demand year">
        <input
          type="number"
          name="demand_year"
          min="1900"
          max="9999"
          value={year}
          onChange={(e) => setYear(e.target.value)}
        />
      </Field>
      {assembly ? (
        <Field label="Assemblies per year">
          <input
            type="number"
            min="1"
            max="2147483647"
            name="bom_roots_per_year"
            value={roots}
            required
            onChange={(e) => setRoots(e.target.value)}
          />
        </Field>
      ) : (
        <Field label="Annual units">
          <input
            type="number"
            min="1"
            max="2147483647"
            name="annual_volume"
            value={direct}
            onChange={(e) => setDirect(e.target.value)}
          />
        </Field>
      )}
      <Field label="Parent assembly">
        <input
          name="parent_assembly"
          maxLength={180}
          required={assembly}
          pattern={assembly ? ".*\\S.*" : undefined}
          value={parent}
          onChange={(e) => setParent(e.target.value)}
        />
      </Field>
      <Field label="Units per parent">
        <input
          type="number"
          name="units_per_parent"
          min="1"
          max="2147483647"
          required={assembly}
          value={units}
          onChange={(e) => setUnits(e.target.value)}
        />
      </Field>
      <p className="desk-full" role="status">
        {total
          ? "Declared demand · " + total
          : "Without a demand basis, year and volume, this use stays out of annual totals."}
        {assembly && " Assembly demand replaces any direct annual quantity for this use."}
      </p>
    </>
  );
}

function Inputs({ value = {}, members }: { value?: Requirements; members?: Member[] }) {
  const [process, choose] = useState(value.process ?? "");
  const specs = normalizeSpecs(value.part_specs);
  const fabrication = value.fabrication;
  const [inspection, requireInspection] = useState(!!value.quality);
  return (
    <>
      <fieldset>
        <legend>Costing requirements</legend>
        <p>Fill in the first four fields to run a calculation. Unknown values can stay blank in a draft.</p>
        <div className="desk-grid">
          <Field label="Order quantity">
            <input
              type="number"
              min="1"
              max="2147483647"
              name="quantity"
              defaultValue={value.quantity}
              required={inspection || process === "weldment_fab"}
            />
          </Field>
          <Field label="Process">
            <select name="process" value={process} onChange={(e) => choose(e.target.value)}>
              <option value="">Choose a process</option>
              {value.process && !processOptions[value.process] && (
                <option value={value.process}>{value.process}</option>
              )}
              {Object.entries(processOptions).map(([k, n]) => (
                <option value={k} key={k}>
                  {n} · {k}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Material class">
            <select name="material" defaultValue={value.material ?? ""}>
              <option value="">Choose material</option>
              {value.material && !materials.includes(value.material) && <option>{value.material}</option>}
              {materials.map((k) => (
                <option key={k} value={k}>
                  {titleCase(k)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Tolerance class">
            <select name="tolerance_class" defaultValue={value.tolerance_class ?? ""}>
              <option value="">Not specified</option>
              <option value="standard">Standard</option>
              <option value="precision">Precision</option>
              <option value="tight">Tight</option>
            </select>
          </Field>
          <Field label="Material grade">
            <input name="grade" required={process === "weldment_fab"} defaultValue={value.grade} maxLength={180} />
          </Field>
          <Field label="Specification revision">
            <input name="source_revision" defaultValue={value.source_revision} maxLength={180} />
          </Field>
        </div>
        {process === "weldment_fab" && <Fabrication source={fabrication} />}
        <details className="desk-fold">
          <summary>Finishing, inspection and certificates</summary>
          <p>These are requirements. Recording one does not establish qualification or include a cost.</p>
          <div className="desk-grid">
            {categories.map(([key, label, options]) => (
              <fieldset key={key} className="desk-options">
                <legend>{label}</legend>
                {options.map(([id, text]) => (
                  <label key={id} className="desk-check">
                    <input name={key} type="checkbox" value={id} defaultChecked={specs?.[key]?.includes(id)} />
                    {text}
                  </label>
                ))}
              </fieldset>
            ))}
          </div>
        </details>
      </fieldset>
      <fieldset>
        <legend>Lot inspection</legend>
        <label className="desk-check">
          <input
            type="checkbox"
            name="require_inspection"
            checked={inspection}
            onChange={(event) => requireInspection(event.target.checked)}
          />
          Require inspection of a specific lot
        </label>
        <div hidden={!inspection}>
          <p>
            Use the lot and specification on the inspection record. Evidence must cover this order quantity and site.
          </p>
          <div className="desk-grid">
            <Field label="Inspection lot">
              <input
                name="inspection_lot"
                required={inspection}
                disabled={!inspection}
                maxLength={180}
                pattern=".*\S.*"
                dir="auto"
                defaultValue={value.quality?.lot}
              />
            </Field>
            <Field label="Inspection specification">
              <input
                name="inspection_specification"
                required={inspection}
                disabled={!inspection}
                maxLength={180}
                pattern=".*\S.*"
                dir="auto"
                defaultValue={value.quality?.specification}
              />
            </Field>
          </div>
        </div>
        {!inspection && value.quality && (
          <p role="status" className="desk-warning">
            Saving removes the inspection requirement from this revision. Existing evidence stays in history.
          </p>
        )}
      </fieldset>
      <fieldset>
        <legend>Demand and ownership</legend>
        <div className="desk-grid">
          <Demand value={value} />
          <Field label="Due date">
            <input type="date" name="due_date" defaultValue={value.due_date} />
          </Field>
          {!!members?.length && (
            <Field label="Assignee">
              <select name="assignee" defaultValue={value.assignee ?? ""}>
                <option value="">Use record owner</option>
                {members.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.label} · {m.user_id}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Information classification">
            <input maxLength={180} name="sensitivity" defaultValue={value.sensitivity} />
          </Field>
          <Field
            label="Current price, USD each"
            hint="Optional. A declared price stays separate from verified evidence."
          >
            <input
              type="number"
              name="price"
              min="0.000001"
              step="0.000001"
              max="10000000"
              defaultValue={value.buy_price?.usd_each}
            />
          </Field>
        </div>
      </fieldset>
    </>
  );
}

export function Register({
  hash,
  back,
  created,
  copy,
  cancel,
}: {
  hash: string | null;
  back: string;
  created: Created;
  copy?: Usage;
  cancel?: () => void;
}) {
  const [selected, pick] = useState(hash ?? "");
  const records = useRead<{ cost_decisions: RecordChoice[] }>(!hash ? "/cost-decisions?limit=50" : null);
  const impact = useRead<Impact>(validHash(selected) ? "/usages/impact?mesh_hash=" + selected : null);
  const { send, error, busy } = useOperation();
  const design = copy?.design;
  const exit = cancel ? (
    <button type="button" className="btn" onClick={cancel}>
      Cancel
    </button>
  ) : (
    <Back href={back} />
  );
  function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!impact.data || !validHash(selected)) return;
    const fields = new FormData(e.currentTarget);
    const text = (k: string) => get(fields, k);
    void send(
      "/usages",
      {
        expected_version: 0,
        mesh_hash: selected,
        design: design ?? {
          source: text("source"),
          part_number: text("part_number"),
          revision: text("revision"),
          iteration: text("iteration"),
          configuration: text("configuration"),
          units: text("units"),
          lifecycle: text("lifecycle"),
          evidence: text("evidence"),
        },
        program: text("program"),
        site: text("site"),
        duty: text("duty"),
        occurrence: text("occurrence"),
        variant: text("variant"),
        requirements: readRequirements(fields, selected),
      },
      created,
    );
  }
  return (
    <div className="desk-reading">
      {exit}
      <ScreenTitle
        title={copy ? "Add another use" : "Register a use"}
        subtitle="One drawing can serve several sites. Each use has its own requirements and approval history."
      />
      <form className="desk-panel desk-form" onSubmit={create}>
        {!hash && (
          <>
            <Field label="Saved part" wide>
              <select required value={selected} onChange={(e) => pick(e.target.value)}>
                <option value="">Choose from your latest cost records</option>
                {records.data?.cost_decisions
                  .filter((r) => validHash(r.mesh_hash))
                  .map((r) => (
                    <option key={r.id} value={r.mesh_hash}>
                      {r.filename} · {r.mesh_hash?.slice(0, 10)}
                    </option>
                  ))}
              </select>
            </Field>
            <Problem error={records.error} retry={records.retry} />
          </>
        )}
        {selected && (
          <div className="desk-source">
            File SHA-256 <code>{selected}</code>
          </div>
        )}
        {impact.loading && <Waiting label="Checking affected records…" />}
        <Problem error={impact.error} retry={impact.retry} />
        {impact.data && (
          <div className="desk-warning">
            <b>
              {impact.data.controlled
                ? "This file already has restricted uses"
                : "Registering restricts access to this file"}
            </b>
            <p>{impact.data.warning}</p>
            <p>
              {impact.data.decisions} cost records · {impact.data.analyses} checks · {impact.data.active_links} active
              links · {impact.data.affected_batches} batches
            </p>
            <p>
              Previously downloaded files cannot be recalled. Grant read access and reviewer roles separately for each
              use.
            </p>
          </div>
        )}
        {design ? (
          <section>
            <h2>
              {design.part_number} · Rev {design.revision}
            </h2>
            <p>
              {design.evidence} · {design.source} · {design.units}
            </p>
          </section>
        ) : (
          <fieldset>
            <legend>Design identity</legend>
            <div className="desk-grid">
              <Field label="Part number">
                <input name="part_number" required maxLength={180} />
              </Field>
              <Field label="Drawing revision">
                <input name="revision" required maxLength={180} />
              </Field>
              <Field label="Iteration">
                <input name="iteration" required maxLength={180} />
              </Field>
              <Field label="Configuration">
                <input name="configuration" required maxLength={180} defaultValue="default" />
              </Field>
              <Field label="Source system">
                <input name="source" required maxLength={180} />
              </Field>
              <Field label="Drawing units">
                <select name="units" required defaultValue="">
                  <option value="">Confirm units</option>
                  <option value="mm">Millimetres</option>
                  <option value="inch">Inches</option>
                </select>
              </Field>
              <Field label="Drawing status">
                <select name="lifecycle">
                  <option value="draft">Draft</option>
                  <option value="released">Released by design owner</option>
                </select>
              </Field>
              <Field label="Source reference" hint="A drawing or release record the reviewer can check.">
                <input required name="evidence" maxLength={2000} />
              </Field>
            </div>
          </fieldset>
        )}
        <fieldset>
          <legend>Where it is used</legend>
          <div className="desk-grid">
            <Field label="Program">
              <input name="program" maxLength={180} required />
            </Field>
            <Field label="Site">
              <input name="site" maxLength={180} required />
            </Field>
            <Field label="Assembly occurrence">
              <input name="occurrence" maxLength={180} required />
            </Field>
            <Field label="Duty">
              <input name="duty" maxLength={180} required />
            </Field>
            <Field label="Variant">
              <input name="variant" maxLength={180} required />
            </Field>
          </div>
        </fieldset>
        <Inputs />
        <label key={selected} className="desk-check">
          <input type="checkbox" required />I checked the source, revision, units and the access changes for this
          file.
        </label>
        <Problem error={error} />
        <div className="desk-actions">
          <Save busy={busy} label="Register use" disabled={!impact.data} />
          {exit}
        </div>
      </form>
    </div>
  );
}

export function EditRequirements({
  row,
  members,
  done,
  cancel,
}: {
  row: Usage;
  members?: Member[];
  done: Created;
  cancel: () => void;
}) {
  const { send, busy, error } = useOperation();
  const fresh = useRead<Usage>(error?.status === 409 ? "/usages/" + row.id : null);
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const requirements = readRequirements(new FormData(e.currentTarget), row.mesh_hash, row.requirements);
    void send("/usages/" + row.id, { expected_version: row.version, requirements }, done, "PATCH");
  }
  return (
    <form className="desk-panel desk-form" onSubmit={save}>
      <h2>Change requirements · v{row.version}</h2>
      <p>Previous decisions stay in history. New estimates and approvals are required for the changed use.</p>
      <Inputs value={row.requirements} members={members} />
      <Problem error={error} />
      {fresh.data && fresh.data.version !== row.version && (
        <div className="desk-warning" role="status">
          <b>Another editor saved v{fresh.data.version}. Your draft is still here.</b>
          <p>Latest values for comparison</p>
          <dl className="desk-facts">
            {Object.entries(fresh.data.requirements).map(([key, v]) => (
              <div key={key}>
                <dt>{titleCase(key)}</dt>
                <dd>{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>
              </div>
            ))}
          </dl>
          <button className="btn" type="button" onClick={() => done(fresh.data!)}>
            Discard my draft and load v{fresh.data.version}
          </button>
        </div>
      )}
      <div className="desk-actions">
        <Save label="Save revision" busy={busy} disabled={!!fresh.data && fresh.data.version !== row.version} />
        <button className="btn" type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
