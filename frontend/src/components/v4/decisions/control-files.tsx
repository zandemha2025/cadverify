"use client";

import { useState, type FormEvent } from "react";
import { Problem, Save, Waiting, Field } from "./components";
import { useOperation, useRead, RequestProblem } from "./data";
import { stamp, titleCase, explain } from "./domain";
import { days, type Context, type Page, type Hold } from "./control-model";

function HoldForm({ ctx, hold }: { ctx: Context; hold?: Hold }) {
  const op = useOperation();
  const [specific, scope] = useState(false);
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const body = { expected_version: ctx.policy.version, reason: form.get("reason") };
    if (hold)
      void op.send(ctx.path("/holds/" + hold.id + "/release"), body, () => ctx.done("Legal hold released."));
    else
      void op.send(ctx.path("/holds"), { ...body, resource: form.get("digest") || null }, () =>
        ctx.done("Legal hold recorded."),
      );
  }
  return (
    <form className="desk-form" onSubmit={save}>
      {!hold && (
        <>
          <label className="desk-check">
            <input type="checkbox" checked={specific} onChange={(e) => scope(e.target.checked)} />
            Limit the hold to one file digest
          </label>
          {specific ? (
            <Field label="File SHA-256" hint="Paste the 64 lowercase hexadecimal characters from its receipt.">
              <input name="digest" required pattern="[0-9a-f]{64}" maxLength={64} />
            </Field>
          ) : (
            <p>This hold will prevent disposal across the organization.</p>
          )}
        </>
      )}
      <Field label={hold ? "Reason to release" : "Reason for the hold"}>
        <textarea name="reason" maxLength={240} rows={2} required />
      </Field>
      <label className="desk-check" key={String(specific)}>
        <input required type="checkbox" />
        {hold
          ? "I confirm disposal can resume if all other conditions allow it."
          : specific
            ? "I confirm the file scope."
            : "I confirm the organization-wide hold."}
      </label>
      <Problem error={op.error} />
      <Save label={hold ? "Release hold" : "Place hold"} busy={op.busy} />
    </form>
  );
}

export function Retention(ctx: Context) {
  const { policy, owner } = ctx;
  const [kind, choose] = useState("originals");
  const rule = policy.retention[kind];
  const op = useOperation();
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void op.send(
      ctx.path("/retention"),
      {
        expected_version: policy.version,
        rules: [{ data_class: kind, days: Number(data.get("days")), method: data.get("method") }],
      },
      () => ctx.done("Retention saved for " + kind + "."),
      "PUT",
    );
  }
  return (
    <>
      <section className="desk-panel">
        <h2>Retention</h2>
        <p>
          Rules start at creation. Shorter periods can immediately expire older encrypted files. Disposal
          requires a separate decision. Confirm backup deletion with the provider.
        </p>
        <Field label="Data class">
          <select
            data-switch-entry
            value={kind}
            onChange={(e) => {
              choose(e.target.value);
              op.clear();
            }}
          >
            {policy.classes.map((k) => (
              <option value={k} key={k}>
                {titleCase(k)} · {policy.retention[k] ? days(policy.retention[k].days) : "Unknown"}
              </option>
            ))}
          </select>
        </Field>
        <form key={kind} className="desk-form" onSubmit={save}>
          <fieldset className="desk-grid" disabled={!owner}>
            <Field label="Days from creation">
              <input type="number" min={1} max={36500} required name="days" defaultValue={rule?.days ?? ""} />
            </Field>
            <Field label="Disposal method">
              <select required name="method" defaultValue={rule?.method ?? ""}>
                <option value="">Choose a method</option>
                <option value="delete">Delete</option>
                <option value="provider_disposal">Provider disposal</option>
              </select>
            </Field>
          </fieldset>
          {owner && (
            <>
              <label className="desk-check">
                <input type="checkbox" required />I reviewed the effect on existing {kind}.
              </label>
              <Problem error={op.error} />
              <Save busy={op.busy} label="Save retention" />
            </>
          )}
        </form>
      </section>
      <section className="desk-panel">
        <h2>Legal holds</h2>
        <p>Preserve data for review. A hold does not extend access after expiry.</p>
        {owner && (
          <details className="desk-fold">
            <summary>New legal hold</summary>
            <HoldForm ctx={ctx} />
          </details>
        )}
        {!policy.holds.length && <p>No holds recorded.</p>}
        {policy.holds.map((h) => (
          <article className="desk-event" key={h.id}>
            <h3>
              {h.released_at ? "Released" : "Active"} · {h.resource ? "File" : "Organization"}
            </h3>
            {h.resource && <code>{h.resource}</code>}
            <p dir="auto">{h.reason}</p>
            <small dir="ltr">
              <time dateTime={h.created_at} dir="ltr">
                {stamp(h.created_at)}
              </time>{" "}
              · Member {h.owner_id}
            </small>
            {h.released_at ? (
              <p>
                Released{" "}
                <time dateTime={h.released_at} dir="ltr">
                  {stamp(h.released_at)}
                </time>{" "}
                · {h.release_reason}
              </p>
            ) : (
              owner && (
                <details className="desk-fold">
                  <summary>Review release</summary>
                  <HoldForm ctx={ctx} hold={h} />
                </details>
              )
            )}
          </article>
        ))}
      </section>
    </>
  );
}

export async function bytes(path: string, opts: RequestInit = {}) {
  const result = await fetch(path, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    ...opts,
  });
  if (!result.ok)
    throw new RequestProblem(result.status, explain(result.status, await result.json().catch(() => null)));
  return result.blob();
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function digest(blob: Blob) {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
}

type Receipt = {
  id: string;
  sha256: string;
  region: string;
  created_at: string;
  disposed_at: string | null;
  policy_version: number;
};
type KeyStatus = "current" | "previous" | "unavailable" | "other_region";
type StoredFile = Receipt & {
  key_status: KeyStatus | "disposed";
  held: boolean;
  expired: boolean;
  rotation_target: string | null;
};
type FilePage = Page<StoredFile> & { key_counts: Record<KeyStatus, number> };
type Disposal = Receipt & {
  eligible: boolean;
  state: string;
  held: boolean;
  expired: boolean;
  backup_disposal: string;
};

function KeyCounts({ counts }: { counts: FilePage["key_counts"] }) {
  return (
    <>
      <dl className="desk-facts control-keys" aria-label="Key status across all retained files">
        <div>
          <dt>Current key</dt>
          <dd>{counts.current}</dd>
        </div>
        <div>
          <dt>Earlier key</dt>
          <dd>{counts.previous}</dd>
        </div>
        <div>
          <dt>Key unavailable</dt>
          <dd>{counts.unavailable}</dd>
        </div>
        <div>
          <dt>Other region</dt>
          <dd>{counts.other_region}</dd>
        </div>
      </dl>
      <p className="desk-note">
        Counts cover all retained files. They reflect the configured keys. Verify a download to check the
        contents. Backups may still need earlier keys.
      </p>
    </>
  );
}

function FileReceipt({
  ctx,
  record,
  allowDownload,
}: {
  ctx: Context;
  record: StoredFile;
  allowDownload: boolean;
}) {
  const [preview, review] = useState<Disposal | null>(null);
  const op = useOperation();
  const [notice, notify] = useState("");
  const base = "/objects/" + encodeURIComponent(record.id);
  function renew(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!allowDownload || !ctx.owner || !record.rotation_target) return;
    const command = { expected_version: ctx.policy.version, target: record.rotation_target };
    void op.run(
      async () => {
        const updated = await op.submit<Receipt>(ctx.path(base + "/encryption"), command, "PUT");
        if (
          updated.id !== record.id ||
          updated.sha256 !== record.sha256 ||
          updated.created_at !== record.created_at ||
          updated.region !== record.region
        )
          throw new RequestProblem(409, "The receipt changed. Reload the files before trying again.");
      },
      () => ctx.done("File re-encrypted. The digest, region and retention date are unchanged."),
    );
  }
  function retrieve() {
    void op.run(
      async () => {
        const blob = await bytes(op.resource(ctx.path(base)));
        if ((await digest(blob)) !== record.sha256)
          throw new RequestProblem(409, "File verification failed. The download was stopped.");
        return blob;
      },
      (blob) => {
        download(blob, record.id + ".bin");
        notify("File digest verified. Download requested.");
      },
    );
  }
  return (
    <article className="desk-event">
      <h3>
        {record.disposed_at ? "Disposed" : "Stored"} ·{" "}
        <time dateTime={record.created_at} dir="ltr">
          {stamp(record.created_at)}
        </time>
      </h3>
      <small>
        Policy {record.policy_version} · {record.region}
      </small>
      <p>SHA-256</p>
      <code dir="ltr">{record.sha256}</code>
      {record.key_status === "current" && <p>Uses the current key.</p>}
      {record.key_status === "previous" && (
        <p>
          {ctx.owner ? "Uses an earlier key." : "Uses an earlier key. Only the legal owner can change it."}
        </p>
      )}
      {record.key_status === "unavailable" && (
        <p className="desk-warning">
          The key for this file is unavailable. Ask the deployment owner to restore it.
        </p>
      )}
      {record.key_status === "other_region" && (
        <p className="desk-warning">This file belongs to a different region. Review the deployment record.</p>
      )}
      {record.held && !record.disposed_at && <p>A legal hold prevents changing this file’s encryption.</p>}
      {record.expired && !record.disposed_at && <p>Access expired. Check disposal to review its status.</p>}
      {allowDownload && ctx.owner && record.rotation_target && (
        <details className="desk-fold">
          <summary>Move to the current key</summary>
          <form className="desk-form" onSubmit={renew}>
            <p>
              ScaleCAD verifies the original and the new copy before replacing the stored ciphertext. The
              region and retention date stay the same.
            </p>
            <label className="desk-check">
              <input type="checkbox" required />I reviewed the digest for this file.
            </label>
            <Save label="Re-encrypt file" busy={op.busy} />
          </form>
        </details>
      )}
      <div className="desk-actions">
        {allowDownload && !record.disposed_at && (
          <button className="btn sm" disabled={op.busy} onClick={retrieve}>
            Verify and download
          </button>
        )}
        <button
          className="btn sm"
          disabled={op.busy}
          onClick={() => void op.run(() => op.call<Disposal>(ctx.path(base + "/disposal")), review)}
        >
          Check disposal
        </button>
      </div>
      <Problem error={op.error} />
      {notice && <p role="status">{notice}</p>}
      {preview && (
        <>
          <p role="status">
            {titleCase(preview.state)} · Backup disposal {preview.backup_disposal}
          </p>
          {ctx.owner && preview.eligible && (
            <form
              className="desk-form"
              onSubmit={(e) => {
                e.preventDefault();
                void op.send(ctx.path(base + "/dispose"), { expected_version: ctx.policy.version }, () =>
                  ctx.done("Stored ciphertext removed. Backup disposal remains unverified."),
                );
              }}
            >
              <Field
                label="Confirm disposal"
                hint={"Type " + record.sha256.slice(-8) + " to permanently remove the stored ciphertext."}
              >
                <input autoComplete="off" required pattern={record.sha256.slice(-8)} />
              </Field>
              <Save label="Dispose of stored file" busy={op.busy} />
            </form>
          )}
        </>
      )}
    </article>
  );
}

export function Pager({ offset, more, page }: { offset: number; more: boolean; page: (n: number) => void }) {
  return offset > 0 || more ? (
    <div className="desk-actions">
      <button type="button" className="btn sm" disabled={!offset} onClick={() => page(offset - 25)}>
        Previous 25
      </button>
      <button type="button" className="btn sm" disabled={!more} onClick={() => page(offset + 25)}>
        Next 25
      </button>
    </div>
  ) : null;
}

export function EncryptedFiles(ctx: Context) {
  const [offset, page] = useState(0);
  const [upload, choose] = useState<{ file: File; id: string } | null>(null);
  const files = useRead<FilePage>(ctx.path("/objects?offset=" + offset));
  const op = useOperation();
  const blocked =
    ctx.policy.blockers.length > 0
      ? "Upload and download are paused. Review the file readiness checks."
      : ctx.policy.profile.mode !== "restricted"
        ? "Choose a restricted upload policy to store or download encrypted files."
        : !ctx.admin.key_available
          ? "No encryption key is available for this region. Contact the deployment owner."
          : null;
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!upload || blocked) return;
    void op.run(
      async () => {
        const receipt = await op.call<Receipt>(
          ctx.path("/objects?command_id=" + upload.id + "&expected_version=" + ctx.policy.version),
          {
            method: "POST",
            body: upload.file,
            headers: { "Content-Type": "application/octet-stream" },
          },
        );
        if ((await digest(upload.file)) !== receipt.sha256)
          throw new RequestProblem(409, "The saved file digest differs. Review the receipt before retrying.");
        return receipt;
      },
      () => ctx.done("Encrypted file stored. The digest matches the selected file."),
    );
  }
  const invalid = upload && (upload.file.size === 0 || upload.file.size > 4194304);
  return (
    <>
      <section className="desk-panel">
        <h2>Encrypted files</h2>
        <p>
          Store an original up to 4 MiB with a tenant encryption key. Files here stay separate from analysis and
          supplier workflows. Receipts record digests without filenames.
        </p>
        {blocked ? (
          <p className="desk-warning">{blocked}</p>
        ) : (
          <form onSubmit={save} className="desk-form">
            <Field label="Original file">
              <input
                type="file"
                required
                disabled={op.busy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  choose(file ? { file, id: crypto.randomUUID() } : null);
                  op.clear();
                }}
              />
            </Field>
            {invalid && <p role="alert">Choose a nonempty file up to 4 MiB.</p>}
            <Problem error={op.error} />
            <Save label="Store encrypted file" busy={op.busy} disabled={!upload || !!invalid} />
          </form>
        )}
      </section>
      <section className="desk-panel">
        <h2>Storage receipts</h2>
        <Problem error={files.error} retry={files.retry} />
        {files.loading && <Waiting />}
        {files.data?.key_counts && <KeyCounts counts={files.data.key_counts} />}
        {files.data && !files.data.items.length && <p>No receipts on this page.</p>}
        {files.data?.items.map((row) => (
          <FileReceipt
            ctx={ctx}
            key={row.id}
            record={row}
            allowDownload={
              !blocked &&
              !row.expired &&
              row.region === ctx.policy.profile.region &&
              (row.key_status === "current" || row.key_status === "previous")
            }
          />
        ))}
        <Pager offset={offset} more={!!files.data?.has_more} page={page} />
      </section>
    </>
  );
}
