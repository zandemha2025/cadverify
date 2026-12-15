"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  FileCheck2,
  FileJson,
  RotateCcw,
  Sheet,
  ShieldCheck,
} from "lucide-react";
import {
  approveCostDecision,
  createRfqPackage,
  downloadRfqPackage,
  fetchCostDecision,
  exportCostJson,
  exportCostCsv,
  reopenCostDecisionApproval,
  setCostDecisionDisposition,
} from "@/lib/api";
import type { CostDecisionDetail } from "@/lib/api";
import {
  COST_DISPOSITION_NOTE_MAX_LENGTH,
  COST_DISPOSITIONS,
  costDispositionBasisLabel,
  inhouseDispositionError,
  type CostDisposition,
} from "@/lib/cost-disposition";
import { SupplierReview } from "@/components/cost/SupplierReview";
import type { SupplierTerms } from "@/lib/decision-review";
import { SavedCostDecisionView } from "@/components/cost/SavedCostDecisionView";
import PdfDownloadButton from "@/components/PdfDownloadButton";
import ShareButton from "@/components/ShareButton";
import { PageHeader } from "@/components/ui/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/components/ui/auth-provider";
import { canMutateWorkspace } from "@/lib/role-capabilities";
import { makeNowEstimate } from "@/lib/verify/derive";

function BackLink({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="-ml-3" onClick={onClick}>
      <ArrowLeft /> Back to cost history
    </Button>
  );
}

function formatDate(iso?: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

function GovernancePanel({
  decision,
  onUpdate,
  canMutate,
}: {
  decision: CostDecisionDetail;
  onUpdate: (patch: Partial<CostDecisionDetail>) => void;
  canMutate: boolean;
}) {
  const [note, setNote] = useState("");
  const [dispositionNote, setDispositionNote] = useState(
    decision.disposition_note ?? ""
  );
  const [dispositionError, setDispositionError] = useState<string | null>(null);
  const [saving, setSaving] = useState<"approve" | "reopen" | null>(null);
  const [savingDisposition, setSavingDisposition] = useState<
    CostDisposition | "withdraw" | "note" | null
  >(null);
  const approved = decision.approval_status === "approved";
  const quantities = decision.result.quantities;
  const savedQty = decision.disposition_basis?.quantity;
  const canRestore = savedQty != null && quantities.includes(savedQty);
  const [outcomeQty, setOutcomeQty] = useState(canRestore ? savedQty : Math.min(...(quantities.length ? quantities : [1])));
  const [reviewSupplier, setReviewSupplier] = useState(false);
  const differentOrder = !!decision.user_disposition && (!canRestore || savedQty !== outcomeQty);
  const supplierChanged = decision.user_disposition === "supplier" && !!decision.supplier_basis_changed;
  const outOfDate = !!(decision.is_stale || decision.rates?.out_of_date);
  const noteLocked = differentOrder || supplierChanged || reviewSupplier || Boolean(savingDisposition || saving);
  const outcomeEstimate = makeNowEstimate(decision.result, outcomeQty);
  const inhouseError = inhouseDispositionError(decision.result, outcomeEstimate);
  const persistedDispositionNote = decision.disposition_note ?? "";
  const dispositionNoteDirty =
    dispositionNote.trim() !== persistedDispositionNote.trim();
  const approveLocked = noteLocked || dispositionNoteDirty || outOfDate;

  useEffect(() => {
    setDispositionNote(decision.disposition_note ?? "");
  }, [decision.disposition_note]);

  async function saveDisposition(
    next: CostDisposition | null,
    action: "choice" | "note" | "withdraw" = "choice",
    terms?: SupplierTerms,
  ) {
    if (!canMutate || saving || savingDisposition || (action === "note" && noteLocked)) return;
    if (action === "choice" && next === "supplier" && !terms) {
      setDispositionError(null);
      setReviewSupplier(true);
      return;
    }
    setSavingDisposition(
      action === "note" ? "note" : next ?? "withdraw"
    );
    setDispositionError(null);
    try {
      const patch = await setCostDecisionDisposition(decision.id, decision, {
        disposition: next,
        note: dispositionNote,
        quantity: action === "choice" && next ? outcomeQty : undefined,
        expected_supplier: terms,
      });
      setReviewSupplier(false);
      onUpdate(patch);
      setDispositionNote(patch.disposition_note ?? "");
      const reopened = approved && patch.approval_status === "unreviewed";
      toast.success(
        action === "note"
          ? reopened
            ? "Outcome note saved; prior approval reopened"
            : "Outcome note saved"
          : next
          ? reopened
            ? "Outcome saved; prior approval reopened"
            : "Outcome saved"
          : reopened
            ? "Outcome withdrawn; prior approval reopened"
            : "Outcome withdrawn"
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : "Outcome was not saved";
      setDispositionError(message);
      toast.error(message);
    } finally {
      setSavingDisposition(null);
    }
  }

  async function approve() {
    if (!canMutate || approveLocked) return;
    setDispositionError(null);
    setSaving("approve");
    try {
      const patch = await approveCostDecision(decision.id, decision, note);
      onUpdate(patch);
      setNote("");
      toast.success("Decision approved");
    } catch (e) {
      const message = e instanceof Error ? e.message : "Approval failed";
      setDispositionError(message);
      toast.error(message);
    } finally {
      setSaving(null);
    }
  }

  async function reopen() {
    if (!canMutate) return;
    setDispositionError(null);
    setSaving("reopen");
    try {
      const patch = await reopenCostDecisionApproval(decision.id, decision);
      onUpdate(patch);
      toast.success("Approval reopened");
    } catch (e) {
      const message = e instanceof Error ? e.message : "Reopen failed";
      setDispositionError(message);
      toast.error(message);
    } finally {
      setSaving(null);
    }
  }

  return (
    <Card tone={outOfDate || supplierChanged ? "warn" : approved ? "pass" : "neutral"}>
      <CardContent compact className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                Decision governance
              </h2>
              {outOfDate || supplierChanged ? (
                <StatusBadge tone="warn" label="Out of date" size="sm" />
              ) : approved ? (
                <StatusBadge tone="pass" label="Approved" size="sm" />
              ) : (
                <StatusBadge tone="neutral" label="Unreviewed" size="sm" />
              )}
            </div>
            {approved ? (
              <p className="text-sm text-muted-foreground">
                {outOfDate || supplierChanged ? "Previously signed off" : "Signed off"} by user {decision.approved_by_user_id ?? "—"} on{" "}
                {formatDate(decision.approved_at)}.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                Awaiting analyst signoff before this decision is used as an RFQ
                or sourcing record.
              </p>
            )}
          </div>

          {canMutate &&
            (approved ? (
              <Button
                variant="secondary"
                size="sm"
                loading={saving === "reopen"}
                disabled={Boolean(savingDisposition) || reviewSupplier}
                onClick={reopen}
              >
                {saving !== "reopen" && <RotateCcw />} Reopen
              </Button>
            ) : outOfDate ? null : (
              <Button
                size="sm"
                loading={saving === "approve"}
                disabled={approveLocked}
                onClick={approve}
              >
                {saving !== "approve" && <ShieldCheck />} Approve
              </Button>
            ))}
        </div>

        <div
          data-testid="cost-decision-disposition"
          className="space-y-3 rounded-[var(--radius-sm)] border border-border bg-muted p-3"
        >
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Recorded outcome
            </p>
            <p className="mt-1 text-sm text-foreground">
              {decision.user_disposition_label ??
                (canMutate
                  ? "Choose what the organization will do with this part."
                  : "No outcome has been recorded.")}
            </p>
            {decision.user_disposition && <p className="mt-1 text-xs text-muted-foreground" data-testid="record-disposition-basis">
              {costDispositionBasisLabel(decision.disposition_basis)}
            </p>}
            {supplierChanged && (
              <p className="mt-1 text-sm text-warn">The supplier price or source changed. Review the current terms and record your choice again before approving.</p>
            )}
            {decision.disposition_updated_at && (
              <p className="mt-1 text-xs text-muted-foreground">
                Updated {formatDate(decision.disposition_updated_at)} by user {" "}
                {decision.disposition_updated_by_user_id ?? "—"}.
              </p>
            )}
          </div>
          {canMutate && (
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                Outcome quantity
                <select aria-label="Outcome quantity" value={outcomeQty} onChange={(e) => {
                  setReviewSupplier(false);
                  setOutcomeQty(Number(e.target.value));
                }} disabled={Boolean(savingDisposition || saving) || !quantities.length}>
                  {quantities.map((q) => <option key={q} value={q}>{q.toLocaleString("en-US")}</option>)}
                </select>
              </label>
              {differentOrder && (
                <div role="status" className="space-y-1 text-xs text-warn">
                  {canRestore ? (
                    <>
                      <p>Choose an outcome to save this order, or return to the saved order before approving.{dispositionNoteDirty && " Returning discards your unsaved outcome note."}</p>
                      <Button type="button" size="sm" variant="secondary" disabled={Boolean(savingDisposition || saving)} onClick={() => {
                        setReviewSupplier(false);
                        setOutcomeQty(savedQty);
                        setDispositionNote(persistedDispositionNote);
                      }}>Show saved outcome</Button>
                    </>
                  ) : <p>The saved quantity is unavailable. Record a new outcome before approving.</p>}
                </div>
              )}
              <p className="text-xs text-muted-foreground">New manufacturing choices apply to {outcomeEstimate ? costDispositionBasisLabel(outcomeEstimate) : "no computed recommendation"}.</p>
              {inhouseError && (
                <p className="text-xs text-destructive" data-testid="record-disposition-route-block">
                  {inhouseError}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
              {COST_DISPOSITIONS.map((option) => {
                const selected = decision.user_disposition === option.key && !differentOrder && !supplierChanged;
                const blockedOption = option.key === "supplier" ? !quantities.includes(outcomeQty) : !outcomeEstimate || (!!inhouseError && option.key === "inhouse");
                return (
                  <Button
                    key={option.key}
                    type="button"
                    size="sm"
                    variant={selected ? "primary" : "secondary"}
                    aria-pressed={selected}
                    data-testid={`record-disposition-${option.key}`}
                    disabled={Boolean(savingDisposition || saving) || reviewSupplier || blockedOption}
                    title={blockedOption ? inhouseError ?? "Select a computed quantity" : undefined}
                    loading={savingDisposition === option.key}
                    onClick={() => void saveDisposition(option.key)}
                  >
                    {option.label}
                  </Button>
                );
              })}
              {decision.user_disposition && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="record-disposition-withdraw"
                  disabled={Boolean(savingDisposition || saving) || reviewSupplier}
                  loading={savingDisposition === "withdraw"}
                  onClick={() => void saveDisposition(null, "withdraw")}
                >
                  Withdraw outcome
                </Button>
              )}
              </div>
              {reviewSupplier && (
                <SupplierReview
                  recordId={decision.id}
                  meshHash={decision.mesh_hash}
                  quantity={outcomeQty}
                  approved={approved}
                  busy={Boolean(savingDisposition || saving)}
                  onCancel={() => setReviewSupplier(false)}
                  onConfirm={(terms) => void saveDisposition("supplier", "choice", terms)}
                />
              )}
            </div>
          )}
          {canMutate ? (
            <>
              <p className="text-xs text-muted-foreground">
                Choose the accountable sourcing action, then add the reason or
                constraint that reviewers need. Changing either the outcome or its
                note reopens any prior approval for a fresh signoff.
              </p>
              <div className="space-y-2">
                <label
                  htmlFor="cost-disposition-note"
                  className="text-xs font-medium text-foreground"
                >
                  Outcome note (optional)
                </label>
                <Textarea
                  id="cost-disposition-note"
                  data-testid="record-disposition-note"
                  value={dispositionNote}
                  onChange={(event) => setDispositionNote(event.target.value)}
                  disabled={Boolean(savingDisposition || saving)}
                  maxLength={COST_DISPOSITION_NOTE_MAX_LENGTH}
                  placeholder="Why this action was chosen, constraints, owner, or next review point"
                  className="min-h-24"
                  aria-describedby="cost-disposition-note-help cost-disposition-note-count"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p
                    id="cost-disposition-note-help"
                    className="text-xs text-muted-foreground"
                  >
                    The note persists beside the immutable cost record and appears
                    in JSON, CSV, and PDF exports.
                  </p>
                  <p
                    id="cost-disposition-note-count"
                    className="font-mono text-xs text-muted-foreground"
                  >
                    {dispositionNote.length}/{COST_DISPOSITION_NOTE_MAX_LENGTH}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-testid="record-disposition-note-save"
                  disabled={
                    !decision.user_disposition ||
                    !dispositionNoteDirty ||
                    noteLocked
                  }
                  loading={savingDisposition === "note"}
                  onClick={() =>
                    decision.user_disposition &&
                    void saveDisposition(decision.user_disposition, "note")
                  }
                >
                  Save outcome note
                </Button>
                {dispositionNoteDirty && (
                  <p
                    role="status"
                    data-testid="record-disposition-unsaved"
                    className="text-xs text-warn"
                  >
                    Unsaved outcome note. Save this note before approving.
                    {approved && " The current approval applies to the saved note."}
                  </p>
                )}
                {!decision.user_disposition && dispositionNote.length > 0 && (
                  <p className="text-xs text-muted-foreground">
                    Choose an outcome to save this note.
                  </p>
                )}
                {dispositionError && (
                  <p
                    role="alert"
                    data-testid="record-disposition-error"
                    className="text-sm text-destructive"
                  >
                    {dispositionError}
                  </p>
                )}
              </div>
            </>
          ) : (
            <div data-testid="cost-decision-read-only" className="space-y-2">
              {decision.disposition_note && (
                <div>
                  <p className="text-xs font-medium text-foreground">Outcome note</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-muted-foreground">
                    {decision.disposition_note}
                  </p>
                </div>
              )}
              <p className="text-xs text-muted-foreground">
                Read-only access. An analyst can record an outcome or change its note.
              </p>
            </div>
          )}
        </div>

        {outOfDate && (
          <div className="flex gap-2 rounded-[var(--radius-sm)] border border-warn-border bg-warn-bg p-3 text-sm text-warn">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div>
              <p className="font-medium">Re-cost before relying on this record.</p>
              <p className="mt-1 text-xs">
                {decision.rates?.out_of_date ? decision.rates.text : decision.stale_reason ?? "Governed assumptions changed"} ·{" "}
                {formatDate(decision.stale_at)}
              </p>
            </div>
          </div>
        )}

        {approved && decision.approval_note && (
          <div className="rounded-[var(--radius-sm)] border border-border bg-muted p-3">
            <div className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              <CheckCircle2 className="size-3.5" aria-hidden /> Approval note
            </div>
            <p
              data-testid="approval-note"
              className="whitespace-pre-wrap break-words text-sm text-foreground"
            >
              {decision.approval_note}
            </p>
          </div>
        )}

        {!approved && canMutate && !outOfDate && (
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={Boolean(savingDisposition)}
            maxLength={1000}
            placeholder="Optional approval note"
            className="min-h-20"
          />
        )}
      </CardContent>
    </Card>
  );
}

export default function CostDecisionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const { user } = useAuth();
  const canMutate = canMutateWorkspace(user?.role);
  const [decision, setDecision] = useState<CostDecisionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState<"json" | "csv" | "rfq" | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchCostDecision(id)
      .then((data) => {
        if (!cancelled) setDecision(data);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  async function runExport(kind: "json" | "csv") {
    if (!decision) return;
    setExporting(kind);
    try {
      if (kind === "json") await exportCostJson(id, decision.filename);
      else await exportCostCsv(id, decision.filename);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setExporting(null);
    }
  }

  async function runRfqPackage() {
    if (!decision || !canMutate) return;
    setExporting("rfq");
    try {
      const pkg = await createRfqPackage({
        decisionIds: [id],
        title: `RFQ package - ${decision.filename}`,
      });
      await downloadRfqPackage(pkg.id, pkg.title);
      toast.success("RFQ package generated");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "RFQ package failed");
    } finally {
      setExporting(null);
    }
  }

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }

  if (error || !decision) {
    return (
      <div className="space-y-4">
        <BackLink onClick={() => router.push("/cost-decisions")} />
        <ErrorState
          title="Cost decision not found"
          message={error ?? "This cost decision could not be loaded."}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <BackLink onClick={() => router.push("/cost-decisions")} />

      <PageHeader
        title={decision.label || decision.filename}
        subtitle={`${decision.file_type.toUpperCase()} · ${new Date(
          decision.created_at
        ).toLocaleString()}`}
        actions={
          <>
            {canMutate && (
              <ShareButton
                analysisId={id}
                kind="cost"
                initialShared={decision.is_public}
                initialShareUrl={decision.share_url}
              />
            )}
            <PdfDownloadButton
              analysisId={id}
              filename={decision.filename}
              kind="cost"
            />
            <Button
              variant="secondary"
              size="sm"
              loading={exporting === "json"}
              onClick={() => runExport("json")}
            >
              {exporting !== "json" && <FileJson />} JSON
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={exporting === "csv"}
              onClick={() => runExport("csv")}
            >
              {exporting !== "csv" && <Sheet />} CSV
            </Button>
            {canMutate && (
              <Button
                variant="secondary"
                size="sm"
                loading={exporting === "rfq"}
                onClick={() => void runRfqPackage()}
              >
                {exporting !== "rfq" && <FileCheck2 />} RFQ ZIP
              </Button>
            )}
          </>
        }
      />

      <p className="break-all font-mono text-xs text-muted-foreground" data-testid="cost-decision-mesh-hash">
        Source SHA-256 · {decision.mesh_hash}
      </p>

      <GovernancePanel
        key={decision.id}
        decision={decision}
        canMutate={canMutate}
        onUpdate={(patch) =>
          setDecision((current) => (current ? { ...current, ...patch } : current))
        }
      />

      <SavedCostDecisionView report={decision.result} />
    </div>
  );
}
