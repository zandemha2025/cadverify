"use client";

import { useState, type FormEvent } from "react";
import { useShell } from "../shell";
import { Field, Save, Problem } from "./components";
import { useOperation } from "./data";
import { seats, titleCase } from "./domain";
import { days, member, type Context, type Evidence, type Profile } from "./control-model";

function useProfile(ctx: Context) {
  const op = useOperation();
  const { refreshUsage } = useShell();
  function update(fields: Partial<Profile>, notice: string) {
    return op.send(
      ctx.path("/profile"),
      { expected_version: ctx.policy.version, profile: { ...ctx.policy.profile, ...fields } },
      () => {
        ctx.done(notice);
        refreshUsage();
      },
      "PUT",
    );
  }
  return { ...op, update };
}

const number = (form: FormData, key: string) => (form.get(key) ? Number(form.get(key)) : null);

export function ProfileSettings(ctx: Context) {
  const { policy, admin, owner } = ctx;
  const p = policy.profile;
  const op = useProfile(ctx);
  const [identity, setIdentity] = useState(p.identity ?? "local");
  const [transfer, setTransfer] = useState(false);
  const [newOwner, chooseOwner] = useState("");
  const [mode, setMode] = useState(p.mode ?? "standard");
  const [programs, setPrograms] = useState(p.named_only_programs?.join("\n") ?? "");
  const names = programs
    .split("\n")
    .map((program) => program.trim())
    .filter(Boolean);
  const changed = names.join("\n") !== (p.named_only_programs ?? []).join("\n");
  const [pause, setPause] = useState(!!p.incident_hold);
  const recovery = (
    <p>
      Save the <a href={"/api/proxy" + ctx.path("/recovery")}>recovery link</a> for the designated
      administrator. To restore standard sign-in, they must open it within 15 minutes of signing in with their
      password and authenticator code.
    </p>
  );
  const canTransfer =
    owner && policy.version > 0 && !policy.holds.some((h) => !h.released_at) && p.identity !== "oidc_mfa";
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (transfer) {
      void op.update({ legal_owner_id: Number(newOwner) }, "Legal ownership transferred.");
      return;
    }
    void op.update(
      {
        legal_owner_id: p.legal_owner_id ?? admin.actor,
        mode,
        incident_hold: pause,
        named_only_programs: names,
        identity,
        recovery_admin_id: identity === "oidc_mfa" ? number(data, "recovery") : null,
        max_key_days: number(data, "key-days"),
        review: {
          admin_seats: data.getAll("seats").map(String),
          max_delegation_days: Number(data.get("delegation")),
          max_approval_days: number(data, "approval"),
          separate_releaser: data.has("releaser"),
          separate_grantor: data.has("grantor"),
        },
      },
      "Organization policy saved.",
    );
  }
  if (!owner)
    return (
      <section className="desk-panel">
        <h2>Policy summary</h2>
        <p>Only the legal owner can change the organization policy, retention or legal holds.</p>
        <dl className="desk-facts">
          <div>
            <dt>Sign-in</dt>
            <dd>{p.identity === "oidc_mfa" ? "Single sign-on with MFA" : "Standard sign-in"}</dd>
          </div>
          <div>
            <dt>Recovery administrator</dt>
            <dd>{member(admin, p.recovery_admin_id)}</dd>
          </div>
          <div>
            <dt>Named suppliers only</dt>
            <dd>{p.named_only_programs?.join(" · ") || "Controlled uses only"}</dd>
          </div>
          <div>
            <dt>API key limit</dt>
            <dd>{p.max_key_days ? days(p.max_key_days) : "No additional limit"}</dd>
          </div>
          <div>
            <dt>Delegation limit</dt>
            <dd>{days(p.review.max_delegation_days)}</dd>
          </div>
          <div>
            <dt>Approval limit</dt>
            <dd>{p.review.max_approval_days ? days(p.review.max_approval_days) : "No additional limit"}</dd>
          </div>
        </dl>
        {p.identity === "oidc_mfa" && recovery}
      </section>
    );
  if (transfer)
    return (
      <section className="desk-panel">
        <h2>Transfer legal ownership</h2>
        <form className="desk-form" onSubmit={save}>
          <p>The new owner takes control of policy, holds and retention. You will lose that authority.</p>
          <Field label="New legal owner">
            <select value={newOwner} required onChange={(e) => chooseOwner(e.target.value)}>
              <option value="">Choose an administrator</option>
              {admin.administrators
                .filter((a) => a.id !== admin.actor)
                .map((a) => (
                  <option value={a.id} key={a.id}>
                    {member(admin, a.id)}
                  </option>
                ))}
            </select>
          </Field>
          {newOwner && <p dir="auto">{member(admin, Number(newOwner))}</p>}
          <label key={newOwner} className="desk-check">
            <input required type="checkbox" />I confirm this transfer to the selected administrator.
          </label>
          <Problem error={op.error} />
          <div className="desk-actions">
            <button className="btn" type="button" disabled={op.busy} onClick={() => setTransfer(false)}>
              Cancel
            </button>
            <Save busy={op.busy} label="Confirm transfer" />
          </div>
        </form>
      </section>
    );
  return (
    <section className="desk-panel">
      <h2>Policy and identity</h2>
      <form className="desk-form" onSubmit={save}>
        {policy.version === 0 && (
          <label className="desk-check">
            <input required type="checkbox" />I accept legal ownership of this policy as{" "}
            {member(admin, admin.actor)}.
          </label>
        )}
        <div className="desk-grid">
          <Field
            label="Upload policy"
            hint="Restricted mode pauses imports, legacy data, supplier access and calculations. Encrypted storage requires an evidence review."
          >
            <select value={mode} onChange={(e) => setMode(e.target.value as Profile["mode"])}>
              <option value="standard">Standard</option>
              <option value="restricted">Restricted</option>
            </select>
          </Field>
          <Field
            label="API key lifetime in days"
            hint="Keys may stop working if they lack a scope or expire after this limit. Leave blank for no additional limit."
          >
            <input type="number" min="1" max="365" name="key-days" defaultValue={p.max_key_days ?? ""} />
          </Field>
        </div>
        <label className="desk-check">
          <input type="checkbox" checked={pause} onChange={(e) => setPause(e.target.checked)} />
          Pause uploads, workspace data and releases for an incident
        </label>
        <fieldset>
          <legend>Sign-in</legend>
          <label className="desk-check">
            <input
              type="checkbox"
              checked={identity === "oidc_mfa"}
              disabled={!admin.oidc_mfa && identity !== "oidc_mfa"}
              onChange={(e) => setIdentity(e.target.checked ? "oidc_mfa" : "local")}
            />
            Require single sign-on with multi-factor authentication
          </label>
          {!admin.oidc_mfa && (
            <p>Sign in with verified OIDC and multi-factor authentication before enabling this rule.</p>
          )}
          {identity === "oidc_mfa" && recovery}
          {identity === "oidc_mfa" && (
            <Field
              label="Recovery administrator"
              hint="Choose a different local administrator who already has multi-factor authentication enabled."
            >
              <select required name="recovery" defaultValue={p.recovery_admin_id ?? ""}>
                <option value="">Choose an administrator</option>
                {admin.administrators
                  .filter((m) => m.id !== admin.actor)
                  .map((a) => (
                    <option value={a.id} key={a.id}>
                      {member(admin, a.id)}
                    </option>
                  ))}
              </select>
            </Field>
          )}
        </fieldset>
        <fieldset>
          <legend>Named suppliers only</legend>
          <p>
            Controlled uses always require a verified recipient and facility. Add legacy programs to block
            anonymous links to their checks, prices and request packages.
          </p>
          <Field
            label="Protected programs"
            hint="One name per line. Enter up to 100 programs, each up to 240 characters. Matching ignores case and extra spaces."
            wide
          >
            <textarea rows={4} value={programs} onChange={(event) => setPrograms(event.target.value)} dir="auto" />
          </Field>
          <p>
            While this list has entries, parts without a clear program stay on hold. Only the policy owner can
            change their program. Clearing this list allows new links for eligible legacy parts.
          </p>
          {changed && (
            <label className="desk-check" key={names.join("\n")}>
              <input type="checkbox" required />I understand that affected links close permanently. Previously
              downloaded copies remain outside our control.
            </label>
          )}
        </fieldset>
        <fieldset>
          <legend>Independent approvals</legend>
          <p>
            Engineering, quality and purchasing need separate reviewers. Choose which roles also require
            organization administrators.
          </p>
          <div className="desk-actions">
            {seats.map((s) => (
              <label className="desk-check" key={s}>
                <input
                  type="checkbox"
                  value={s}
                  name="seats"
                  defaultChecked={p.review.admin_seats.includes(s)}
                />
                {titleCase(s)}
              </label>
            ))}
          </div>
          <div className="desk-grid">
            <Field label="Delegation limit in days">
              <input
                type="number"
                name="delegation"
                required
                min={1}
                max={365}
                defaultValue={p.review.max_delegation_days}
              />
            </Field>
            <Field label="Approval limit in days" hint="Leave blank for no additional limit.">
              <input
                type="number"
                name="approval"
                min={1}
                max={365}
                defaultValue={p.review.max_approval_days ?? ""}
              />
            </Field>
          </div>
          <label className="desk-check">
            <input type="checkbox" name="grantor" defaultChecked={p.review.separate_grantor} />
            Require a separate administrator to grant review authority
          </label>
          <label className="desk-check">
            <input type="checkbox" name="releaser" defaultChecked={p.review.separate_releaser} />
            Require a separate person to release the decision
          </label>
        </fieldset>
        {(mode !== (p.mode ?? "standard") ||
          pause !== !!p.incident_hold ||
          identity !== (p.identity ?? "local")) && (
          <label key={mode + pause + identity} className="desk-check desk-warning">
            <input type="checkbox" required />I reviewed how the changed access rules affect current users.
          </label>
        )}
        <Problem error={op.error} />
        <div className="desk-actions">
          <Save busy={op.busy} label="Save policy" />
          {canTransfer && (
            <button
              type="button"
              className="btn"
              disabled={op.busy}
              onClick={() => {
                if (window.confirm("Leave the policy form? Unsaved edits will be discarded."))
                  setTransfer(true);
              }}
            >
              Transfer ownership
            </button>
          )}
        </div>
        {policy.version > 0 && !canTransfer && (
          <small>Ownership changes require standard sign-in and no active legal holds.</small>
        )}
        {admin.truncated && <small>Only the first 500 administrators are listed.</small>}
      </form>
    </section>
  );
}

const fields = {
  processor: "Processor",
  classification: "Data classification",
  region: "Processing region",
  key_owner: "Key owner",
  access: "Access route",
  disposal: "Disposal method",
  contract_ref: "Contract reference",
} as const;
const services = ["web", "api", "worker", "schema"] as const;
export function Deployment(ctx: Context) {
  const { policy, owner } = ctx;
  const p = policy.profile;
  const [kind, setKind] = useState(
    () => policy.inventory.find((r) => r.decision === "unknown")?.kind ?? "upload",
  );
  const details = p.inventory?.find((i) => i.kind === kind);
  const service = policy.inventory.find((r) => r.kind === kind);
  const op = useProfile(ctx);
  const evidence = useProfile(ctx);
  const [warn, setWarn] = useState("");
  function release(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const versions = Object.fromEntries(
      services.map((s) => [s, String(form.get(s)).trim()]),
    ) as Profile["versions"];
    if (versions && new Set(Object.values(versions)).size !== 1) {
      setWarn("The release differs across components. Reconcile the evidence before saving.");
      return;
    }
    setWarn("");
    void op.update({ region: String(form.get("region")), versions }, "Deployment details recorded.");
  }
  function record(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const entry = { kind, ...Object.fromEntries(form.entries()) } as Evidence;
    void evidence.update(
      { inventory: [...(p.inventory ?? []).filter((i) => i.kind !== kind), entry] },
      "Evidence recorded for " + titleCase(kind) + ".",
    );
  }
  return (
    <>
      <section className="desk-panel">
        <h2>Deployment record</h2>
        <p>
          Enter the release identifier each component was deployed from, including the migration source. Verify
          these identifiers independently.
        </p>
        <form className="desk-form" onSubmit={release}>
          <fieldset className="desk-grid" disabled={!owner}>
            <Field label="Required data region" wide>
              <input autoComplete="off" name="region" maxLength={240} required defaultValue={p.region ?? ""} />
            </Field>
            {services.map((s) => (
              <Field key={s} label={(s === "api" ? "API" : titleCase(s)) + " release"}>
                <input
                  name={s}
                  required
                  maxLength={240}
                  autoComplete="off"
                  defaultValue={p.versions?.[s] ?? ""}
                />
              </Field>
            ))}
          </fieldset>
          {warn && (
            <p role="alert" className="desk-warning">
              {warn}
            </p>
          )}
          <Problem error={op.error} />
          {owner && <Save busy={op.busy} label="Save deployment" />}
        </form>
      </section>
      <section className="desk-panel">
        <h2>Processing inventory</h2>
        <p>
          {policy.inventory.filter((i) => i.decision !== "unknown").length} of {policy.inventory.length}{" "}
          recorded. Unknown processing decisions block encrypted uploads.
        </p>
        <Field label="Data or service">
          <select
            data-switch-entry
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              evidence.clear();
            }}
          >
            {policy.inventory.map((i) => (
              <option key={i.kind} value={i.kind}>
                {titleCase(i.kind)} · {titleCase(i.decision)}
              </option>
            ))}
          </select>
        </Field>
        <p>
          {service?.purpose}. Retention{" "}
          {policy.retention[kind]?.days ? days(policy.retention[kind].days) : "unknown"}.
        </p>
        <form className="desk-form" onSubmit={record} key={kind}>
          <fieldset className="desk-grid" disabled={!owner}>
            <Field label="Processing decision">
              <select name="decision" defaultValue={details?.decision ?? "unknown"}>
                <option value="unknown">Unknown</option>
                <option value="allowed">Allowed</option>
                <option value="forbidden">Forbidden</option>
              </select>
            </Field>
            <Field label="Evidence date">
              <input
                type="date"
                required
                name="evidence_date"
                max={new Date().toISOString().slice(0, 10)}
                defaultValue={details?.evidence_date ?? ""}
              />
            </Field>
            <Field label="Valid through" hint="Encrypted uploads and downloads pause after this date in UTC.">
              <input type="date" required name="valid_until" defaultValue={details?.valid_until ?? ""} />
            </Field>
            {Object.entries(fields).map(([name, label]) => (
              <Field key={name} label={label}>
                <input
                  required
                  name={name}
                  maxLength={240}
                  dir="auto"
                  defaultValue={details?.[name as keyof typeof fields] ?? ""}
                />
              </Field>
            ))}
          </fieldset>
          <Problem error={evidence.error} />
          {owner && <Save busy={evidence.busy} label="Save evidence" />}
        </form>
      </section>
    </>
  );
}
