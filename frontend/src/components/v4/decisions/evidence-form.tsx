"use client";
import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { R } from "../routes";
import { Empty, Field, Problem, Save, Waiting } from "./components";
import { useRead, useOperation } from "./data";
import { validHash, type Queue, type Usage } from "./domain";
import { Facts, SourceData } from "./facts";
import { sentPath, supplier, textField, fields, charges, type RequestDetail } from "./sourcing-model";
import { Price } from "./sourcing-parts";
import { entryUrl, jobFields, stageFields, type Stage } from "./evidence-model";
import { PreviewBatch } from "./evidence-stage";

function Hash({ name, label }: { name: string; label: string }) {
  const [digest, set] = useState("");
  const [issue, warn] = useState("");
  const seq = useRef(0);
  async function hash(file: File | undefined) {
    const current = ++seq.current;
    set("");
    warn("");
    if (!file) return;
    if (file.size === 0 || file.size > 64 * 1024 * 1024) {
      warn("For a file over 64 MiB, enter its SHA-256 below. Empty files cannot serve as evidence.");
      return;
    }
    try {
      const value = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      if (seq.current === current)
        set(Array.from(new Uint8Array(value), (n) => n.toString(16).padStart(2, "0")).join(""));
    } catch {
      if (seq.current === current) warn("Couldn’t read the file. Enter its digest below.");
    }
  }
  return (
    <div className="desk-stack">
      <Field label={label + " file"}>
        <input type="file" onChange={(e) => void hash(e.target.files?.[0])} />
      </Field>
      {issue && <p role="alert">{issue}</p>}
      <Field label={label + " SHA-256"}>
        <input
          name={name}
          dir="ltr"
          required
          pattern="[a-f0-9]{64}"
          title="Enter a 64-character SHA-256 digest."
          value={digest}
          onChange={(e) => {
            seq.current++;
            set(e.target.value.trim().toLowerCase());
          }}
        />
      </Field>
    </div>
  );
}

export function SelectUsage() {
  const [offset, move] = useState(0);
  const page = useRead<Queue>("/usages?status=reviewed&role=write&limit=25&offset=" + offset);
  return (
    <section className="desk-panel">
      <h2>Choose an approved use</h2>
      <p>
        Match the drawing, revision, site, route and lot to the source record. The buyer needs write access on this
        use.
      </p>
      <Problem error={page.error} retry={page.retry} />
      {page.loading && <Waiting />}
      {page.data && (
        <>
          {!page.data.items.length && (
            <p className="desk-note">
              No approved uses on this page. <Link href={R.queue}>Open the work queue</Link>
            </p>
          )}
          <ul className="desk-list">
            {page.data.items.map((item) => (
              <li key={item.id} className="desk-spread">
                <div>
                  <b dir="auto">
                    {item.design.part_number} · {item.design.revision} · {item.site}
                  </b>
                  <p dir="auto">
                    {item.program} · {item.variant} · {item.requirements.process} · {item.requirements.quantity}{" "}
                    pieces
                  </p>
                </div>
                <Link href={entryUrl(item.id)} className="btn sm">
                  Add source line
                </Link>
              </li>
            ))}
          </ul>
          {page.data.count > 25 && (
            <div className="desk-actions">
              <button className="btn sm" type="button" disabled={!offset} onClick={() => move(offset - 25)}>
                Previous
              </button>
              <button
                className="btn sm"
                type="button"
                disabled={offset + 25 >= page.data.count}
                onClick={() => move(offset + 25)}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Text({
  name,
  label,
  value,
  required = true,
}: {
  name: string;
  label: string;
  value?: string;
  required?: boolean;
}) {
  return (
    <Field label={label}>
      <input dir="auto" name={name} required={required} maxLength={160} defaultValue={value} />
    </Field>
  );
}
function Amount({ name, label, value, readOnly }: {
  name: string;
  label: string;
  value?: string;
  readOnly?: boolean;
}) {
  return (
    <Field label={label}>
      <input
        name={name}
        dir="ltr"
        required
        inputMode="decimal"
        pattern="[0-9]{1,10}(\.[0-9]{1,6})?"
        title="Enter an amount with up to six decimal places."
        defaultValue={value}
        readOnly={readOnly}
      />
    </Field>
  );
}
function specText(specs: Record<string, unknown> | undefined, key: string) {
  const values = specs?.[key];
  return Array.isArray(values) ? values.join(", ") : undefined;
}
function Entry({ row, request, corrects }: { row: Usage; request?: RequestDetail; corrects: string | null }) {
  const op = useOperation();
  const [stage, show] = useState<Stage | null>(null);
  const [problem, warn] = useState("");
  const [draft, review] = useState<object | null>(null);
  const offer = request?.offers.at(-1);
  const [kind, type] = useState(offer ? "quote" : "test");
  const [allCosts, setCosts] = useState(!!offer?.scope?.charges);
  const [basis, setBasis] = useState(offer?.currency ?? "");
  const [split, study] = useState("development");
  const [withLead, lead] = useState(!!offer);
  const duty = row.requirements;
  const fab = duty.fabrication;
  const supplied = offer?.scope?.fabrication;
  const decision = row.decision;
  const specs = duty.part_specs;
  const sourceDate = offer ? new Date(offer.submitted_at).toISOString().slice(0, 10) : undefined;
  const today = new Date().toISOString().slice(0, 10);
  const paid = kind === "actual" || kind === "invoice" || kind === "receipt";
  if (!decision?.release_ready || !row.permissions.includes("write"))
    return (
      <Empty title="Source line on hold">
        <p>You need a current approved decision and write access on this use.</p>
        <Link href={R.queue + "?usage=" + row.id}>Review decision</Link>
      </Empty>
    );
  if (
    request &&
    (!offer ||
      request.invitation.usage_id !== row.id ||
      request.invitation.status !== "quoted" ||
      decision.snapshot_hash !== request.invitation.snapshot_hash)
  )
    return (
      <Empty title="Bid unavailable">
        <p>Check that the current bid still matches this decision and the sender’s access is active.</p>
      </Empty>
    );
  if (fab && request && (!supplied || supplied.manifest_sha256 !== request.invitation.manifest_sha256))
    return (
      <Empty title="Assembly price unavailable">
        <p>Request a replacement with the material grade and a supplier price for every assembly operation.</p>
      </Empty>
    );
  function preview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const text = (n: string) => textField(data, n);
    const purposes = data.getAll("purpose");
    if (!purposes.length) {
      warn("Choose at least one permitted purpose.");
      return;
    }
    if (!Intl.supportedValuesOf("currency").includes(basis)) {
      warn("Choose a supported three-letter currency code.");
      return;
    }
    const through = text("rate_through");
    const date = text("quoted_at");
    if (basis !== "USD" && (text("rate_date") > date || (through || text("rate_date")) < date)) {
      warn("Use a rate that covers the source date. Enter its end date if it covers a period.");
      return;
    }
    if (!decision || !validHash(text("drawing_sha256")) || !validHash(text("source_doc_sha256"))) {
      warn("Confirm the document digests.");
      return;
    }
    const observations = Object.entries(fields(data, Object.keys(jobFields))).filter(([, v]) => !!v);
    const counts = stageFields.filter((k) => text(k)).map((k) => [k, Number(text(k))]);
    const line = {
      ...Object.fromEntries(counts),
      ...(observations.length ? { measurements: Object.fromEntries(observations) } : {}),
      ...fields(data, [
        "reference",
        "spec_revision",
        "material",
        "finish",
        "inspection",
        "supplier_group",
        "unit",
        "amount",
        "terms",
        "quoted_at",
        "valid_until",
        "source_doc_sha256",
        "drawing_sha256",
        "permission_ref",
      ]),
      kind,
      currency: basis,
      usage_id: row.id,
      usage_version: row.version,
      decision_id: decision.id,
      snapshot_hash: decision.snapshot_hash,
      revision: row.design.revision,
      cad_sha256: row.mesh_hash,
      process: duty.process,
      material_class: duty.material,
      site: row.site,
      quantity: duty.quantity,
      offer_id: offer?.id,
      corrects: corrects ?? undefined,
      purposes,
      split,
      ...(paid ? { quantity_accepted: Number(data.get("quantity_accepted")) } : {}),
      ...(basis !== "USD"
        ? {
            fx: {
              usd_rate: text("usd_rate"),
              source: text("rate_source"),
              as_of: text("rate_date"),
              valid_through: through || undefined,
            },
          }
        : {}),
      ...(withLead ? { lead_days: Number(data.get("lead_days")), lead_basis: text("lead_basis") } : {}),
      ...(allCosts ? { charges: fields(data, Object.keys(charges)) } : {}),
      ...(fab
        ? {
            weldment: {
              assembly_sha256: fab.assembly_sha256,
              lot: fab.lot,
              shop_process: fab.shop_process,
              inspection: fab.inspection,
              breakdown_sha256: fab.breakdown_sha256,
              ...Object.fromEntries(Object.keys(fab.breakdown ?? {}).map((k) => [k, text("job_" + k)])),
            },
          }
        : {}),
    };
    warn("");
    void op.run(
      () => op.submit<Stage>(supplier + "/imports/preview", { rows: [line] }),
      (result) => {
        review(line);
        show(result);
      },
    );
  }
  return (
    <div className="desk-stack">
      <section className="desk-panel">
        <h2 dir="auto">
          {row.design.part_number} · {row.design.revision} · {row.site}
        </h2>
        <Facts
          values={{
            material_class: duty.material,
            route: duty.process,
            lot: duty.quantity,
            drawing_revision: row.design.revision,
            source: row.design.source,
            requirements: row.version,
          }}
        />
        {corrects && (
          <p>
            Correction to <code>{corrects}</code>. Use a new reference.
          </p>
        )}
        {offer && <Price offer={offer} />}
        <SourceData
          label="Decision identifiers for CSV"
          value={{
            usage_id: row.id,
            usage_version: row.version,
            decision_id: decision.id,
            snapshot_hash: decision.snapshot_hash,
            cad_sha256: row.mesh_hash,
            offer_id: offer?.id,
          }}
        />
      </section>
      <form className="desk-panel desk-stack" onSubmit={preview} hidden={!!stage} autoComplete="off">
        <h2>Source line</h2>
        <p>
          Use only records you have permission to share. If the supplier or price is unknown, leave the use without
          a receipt. For practice, use a test record.
        </p>
        <fieldset className="desk-grid" disabled={op.busy}>
          <Field label="Record type">
            <select name="kind" value={kind} onChange={(e) => type(e.target.value)} disabled={!!offer}>
              {!offer && <option value="test">Test only · excluded</option>}
              <option value="quote">Supplier quote</option>
              <option value="order">Purchase order</option>
              <option value="receipt">Goods receipt</option>
              <option value="invoice">Invoice</option>
              <option value="actual">Internal actual cost</option>
            </select>
          </Field>
          <Text label="Unique source reference" name="reference" />
          <Text label="Supplier group code" name="supplier_group" value={request?.invitation.supplier_group} />
          <Text label="Specification revision" name="spec_revision" value={duty.source_revision} />
          <Text label="Material grade" name="material" value={duty.grade} />
          <Text label="Finish" name="finish" value={specText(specs, "finishes")} />
          <Text
            label="Inspection required"
            name="inspection"
            value={fab?.inspection ?? specText(specs, "inspection")}
          />
          <Field label="Source date (UTC)">
            <input name="quoted_at" type="date" required defaultValue={sourceDate} max={today} />
          </Field>
          <Field label="Valid through (UTC)" hint="Use the earlier of the permission and the document expiry.">
            <input
              name="valid_until"
              type="date"
              required
              min={today}
              max={offer?.scope?.valid_until}
              defaultValue={offer?.scope?.valid_until}
            />
          </Field>
        </fieldset>
        <h3>Commercial basis</h3>
        <fieldset className="desk-grid" disabled={op.busy}>
          <Amount name="amount" label="Recurring amount" value={offer?.amount} readOnly={!!supplied} />
          <Field label="Price basis">
            <select name="unit" required defaultValue={offer || fab ? "each" : ""}>
              <option value="">Choose a unit</option>
              <option value="each">Per piece</option>
              {!offer && !fab && <option value="per_100">Per 100 pieces</option>}
            </select>
          </Field>
          <Field label="Currency code">
            <input
              name="currency"
              dir="ltr"
              minLength={3}
              maxLength={3}
              required
              pattern="[A-Z]{3}"
              value={basis}
              onChange={(e) => setBasis(e.target.value.toUpperCase())}
            />
          </Field>
          <Text name="terms" label="Terms" value={offer?.terms ?? undefined} />
          {paid && (
            <Field label="Accepted pieces">
              <input type="number" required min={1} max={duty.quantity} name="quantity_accepted" />
            </Field>
          )}
          {basis.length === 3 && basis !== "USD" && (
            <>
              <Amount name="usd_rate" label={"USD per " + basis} />
              <Text name="rate_source" label="Exchange rate source" />
              <Field label="Rate date">
                <input name="rate_date" type="date" required max={today} />
              </Field>
              <Field label="Rate valid through" hint="Leave blank for a single day.">
                <input name="rate_through" type="date" />
              </Field>
            </>
          )}
        </fieldset>
        {paid && (
          <>
            <h3>Trace this lot</h3>
            <p>
              Enter known counts from the same lot. Leave missing stages blank. A different billed lot needs a
              separate review.
            </p>
            <fieldset className="desk-grid" disabled={op.busy}>
              {stageFields.map((name) => (
                <Field key={name} label={"Pieces " + name.slice(9)}>
                  <input name={name} type="number" min={1} max={2147483647} />
                </Field>
              ))}
            </fieldset>
          </>
        )}
        {kind === "actual" && (
          <>
            <h3>Job observations</h3>
            <p>
              Use measured totals for this lot, except for the run time per good unit. Enter zero only when
              observed. Leave unknown fields empty.
            </p>
            <fieldset className="desk-grid" disabled={op.busy}>
              {Object.entries(jobFields).map(([name, label]) => (
                <Field key={name} label={label}>
                  <input
                    name={name}
                    type="number"
                    min={0}
                    max={name === "yield_fraction" ? 1 : 9999999999}
                    step={name === "scrap_units" ? 1 : 0.000001}
                  />
                </Field>
              ))}
            </fieldset>
          </>
        )}
        <label className="desk-check">
          <input type="checkbox" checked={withLead} disabled={!!offer} onChange={(e) => lead(e.target.checked)} />
          The record includes a lead time.
        </label>
        {withLead && (
          <div className="desk-grid">
            <Field label="Lead days">
              <input type="number" name="lead_days" required min={0} max={3650} defaultValue={offer?.lead_days} />
            </Field>
            <Text name="lead_basis" label="Lead basis" value={offer?.lead_basis ?? undefined} />
          </div>
        )}
        <label className="desk-check">
          <input
            type="checkbox"
            checked={allCosts}
            disabled={!!offer}
            onChange={(e) => setCosts(e.target.checked)}
          />
          All extra charges for the lot are known.
        </label>
        {allCosts ? (
          <div className="desk-grid">
            {Object.entries(charges).map(([key, label]) => (
              <Amount
                key={key}
                name={key}
                label={label}
                value={offer?.scope?.charges?.[key as keyof typeof charges]}
              />
            ))}
          </div>
        ) : (
          <p className="desk-note">No delivered total will be reported.</p>
        )}
        {fab && (
          <>
            <h3>Fabrication costs for one completed assembly</h3>
            <p>
              {supplied
                ? "These amounts come from the named bid. Ask the supplier for any correction."
                : "Enter the supplier breakdown. Components must reconcile to the recurring amount."}{" "}
              Lot {fab.lot} ·{" "}
              {fab.shop_process} · {fab.inspection}
            </p>
            <div className="desk-grid">
              {Object.keys(fab.breakdown ?? {}).map((k) => (
                <Amount
                  name={"job_" + k}
                  key={k}
                  label={k.replaceAll("_", " ")}
                  value={supplied?.breakdown[k]}
                  readOnly={!!supplied}
                />
              ))}
            </div>
          </>
        )}
        <h3>Trace back to the original</h3>
        <p>
          To calculate a fingerprint, select a file here or paste an existing SHA-256 digest. Only the digests are
          submitted. Keep the originals in your approved repository.
        </p>
        <div className="desk-grid">
          <Hash name="drawing_sha256" label="Drawing" />
          <Hash name="source_doc_sha256" label="Source document" />
        </div>
        <fieldset className="desk-grid" disabled={op.busy}>
          <Text name="permission_ref" label="Permission reference" />
          <Field label="Dataset">
            <select value={split} onChange={(e) => study(e.target.value)}>
              <option value="development">Working records</option>
              <option value="evaluation">Held out for evaluation</option>
            </select>
          </Field>
        </fieldset>
        <fieldset className="desk-options" key={kind + split}>
          <legend>Permitted uses</legend>
          <label className="desk-check">
            <input type="checkbox" name="purpose" value="comparison" />
            Private comparison
          </label>
          {split === "development" && kind !== "test" && (
            <>
              <label className="desk-check">
                <input type="checkbox" name="purpose" value="planning" />
                Planning
              </label>
              {kind === "actual" && !fab && (
                <label className="desk-check">
                  <input type="checkbox" name="purpose" value="training" />
                  Private calibration study
                </label>
              )}
            </>
          )}
        </fieldset>
        {kind === "test" && (
          <p className="desk-warning">Test records stay excluded from comparisons, planning and calibration.</p>
        )}
        <label className="desk-check">
          <input type="checkbox" required />I matched this line to the approved revision and confirmed permission
          to stage these fields.
        </label>
        {problem && <p role="alert">{problem}</p>}
        <Problem error={op.error} />
        <div className="desk-actions">
          <Save busy={op.busy} label="Preview source line" />
          <Link href={R.ledger}>Cancel</Link>
        </div>
      </form>
      {stage && (
        <>
          <SourceData value={draft} label="Exact submitted line" />
          <PreviewBatch preview={stage} onBack={() => show(null)} />
        </>
      )}
    </div>
  );
}
export function NewReceipt({
  id,
  invitation,
  corrects,
}: {
  id: string;
  invitation: string | null;
  corrects: string | null;
}) {
  const usage = useRead<Usage>("/usages/" + id);
  const detail = useRead<RequestDetail>(invitation ? sentPath + "/" + invitation : null);
  if (usage.error || detail.error)
    return (
      <>
        <Problem error={usage.error} retry={usage.retry} />
        <Problem error={detail.error} retry={detail.retry} />
      </>
    );
  if (!usage.data || (invitation && !detail.data)) return <Waiting />;
  return <Entry row={usage.data} request={detail.data ?? undefined} corrects={corrects} />;
}
