"use client";

import { use, useEffect, useState } from "react";
import { SupplierReview } from "@/components/cost/SupplierReview";
import type { SupplierTerms } from "@/lib/decision-review";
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
import { approvalWarning } from "@/components/v4/records/standing";
import { staleText } from "@/components/v4/records/words";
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
  const warning = approvalWarning(decision);
  const [reviewingSupplier, setReviewingSupplier] = useState(false);
  const quantities = decision.result.quantities?.length ? decision.result.quantities : decision.quantities ?? [];
  const basis = decision.disposition_basis;
  const recordedQty = basis && quantities.includes(basis.quantity) ? basis.quantity : null;
  const [outcomeQty, setOutcomeQty] = useState(recordedQty ?? Math.min(...(quantities.length ? quantities : [1])));
  const differentQuantity = !!decision.user_disposition && recordedQty !== outcomeQty;
  const outcomeEstimate = makeNowEstimate(decision.result, outcomeQty);
  const sameRoute = !!basis && !!outcomeEstimate && outcomeEstimate.process === basis.process && outcomeEstimate.material === basis.material;
  const inhouseError = inhouseDispositionError(decision.result, outcomeEstimate);
  const persistedDispositionNote = decision.disposition_note ?? "";
  const dispositionNoteDirty =
    dispositionNote.trim() !== persistedDispositionNote.trim();

  const noteLocked = Boolean(savingDisposition || saving || decision.supplier_basis_changed) || differentQuantity || reviewingSupplier;
  const approvalLocked = noteLocked || dispositionNoteDirty || !!warning;

  useEffect(() => {
    setDispositionNote(decision.disposition_note ?? "");
  }, [decision.disposition_note]);

  async function saveDisposition(
    next: CostDisposition | null,
    action: "choice" | "note" | "withdraw" = "choice",
    terms?: SupplierTerms,
  ) {
    if (!canMutate || saving || savingDisposition) return;
    if (action === "note" && noteLocked) return;
    if (action === "choice" && next === "supplier" && !terms) {
      setDispositionError(null);
      setReviewingSupplier(true);
      return;
    }
    if (!terms) setReviewingSupplier(false);
    setSavingDisposition(
      action === "note" ? "note" : next ?? "withdraw"
    );
    setDispositionError(null);
    try {
      const patch = await setCostDecisionDisposition(decision.id, decision, {
        disposition: next,
        note: next ? dispositionNote : undefined,
        quantity: action === "choice" && next ? outcomeQty : undefined,
        expected_supplier: terms,
      });
      setReviewingSupplier(false);
      const wasApproved = approved && patch.approval_status !== "approved";
      onUpdate(patch);
      setDispositionNote(patch.disposition_note ?? "");
      toast.success(
        action === "note"
          ? wasApproved
            ? "Outcome note saved; prior approval reopened"
            : "Outcome note saved"
          : next
          ? wasApproved
            ? "Outcome saved; prior approval reopened"
            : "Outcome saved"
          : wasApproved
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
    if (!canMutate || approvalLocked) return;
    setSaving("approve");
    try {
      const patch = await approveCostDecision(decision.id, decision, note);
      onUpdate(patch);
      setNote("");
      toast.success("Decision approved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Approval failed");
    } finally {
      setSaving(null);
    }
  }

  async function reopen() {
    if (!canMutate) return;
    setSaving("reopen");
    try {
      const patch = await reopenCostDecisionApproval(decision.id, decision);
      onUpdate(patch);
      toast.success("Approval reopened");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Reopen failed");
    } finally {
      setSaving(null);
    }
  }

  return (
    <Card tone={warning ? "warn" : approved ? "pass" : "neutral"}>
      <CardContent compact className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                Decision governance
              </h2>
              {warning ? (
                <StatusBadge tone="warn" label={warning} size="sm" />
              ) : approved ? (
                <StatusBadge tone="pass" label={differentQuantity ? "Saved outcome approved" : "Approved"} size="sm" />
              ) : (
                <StatusBadge tone="neutral" label="Unreviewed" size="sm" />
              )}
            </div>
            {canMutate && differentQuantity ? (
              <div className="space-y-1 text-sm" role="status">
                {recordedQty !== null ? (
                  <>
                    <p>Return to the saved quantity to edit the note or approve the outcome.{dispositionNoteDirty && " Returning discards your unsaved outcome note."}</p>
                    <Button type="button" size="sm" variant="secondary" disabled={Boolean(saving || savingDisposition)}
                      onClick={() => {
                        setReviewingSupplier(false);
                        setOutcomeQty(recordedQty);
                        setDispositionNote(persistedDispositionNote);
                      }}>
                      Show saved outcome
                    </Button>
                  </>
                ) : <p>The recorded quantity is unavailable. Record a new outcome before approval.</p>}
              </div>
            ) : canMutate && !approved && !warning && decision.user_disposition && basis ? (
              <p className="text-sm">Approval covers the saved outcome · {costDispositionBasisLabel(basis)}</p>
            ) : null}
            {approved ? (
              <p className="text-sm text-muted-foreground">
                {warning ? "Prior approval" : "Signed off"} by user {decision.approved_by_user_id ?? "—"} on{" "}
                {formatDate(decision.approved_at)}.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">
                Awaiting analyst signoff before this decision is used as an RFQ
                or sourcing record.
              </p>
            )}
          </div>

          {canMutate && (approved || !warning) &&
            (approved ? (
              <Button
                variant="secondary"
                size="sm"
                loading={saving === "reopen"}
                disabled={Boolean(savingDisposition) || reviewingSupplier}
                onClick={reopen}
              >
                {saving !== "reopen" && <RotateCcw />} Reopen
              </Button>
            ) : (
              <Button
                size="sm"
                loading={saving === "approve"}
                disabled={approvalLocked}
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
            {decision.disposition_updated_at && (
              <p className="mt-1 text-xs text-muted-foreground">
                Updated {formatDate(decision.disposition_updated_at)} by user {" "}
                {decision.disposition_updated_by_user_id ?? "—"}.
              </p>
            )}
          </div>
          {canMutate && (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <label htmlFor="outcome-quantity">Outcome quantity</label>
                <select
                  id="outcome-quantity"
                  value={outcomeQty}
                  onChange={(e) => { setReviewingSupplier(false); setOutcomeQty(Number(e.target.value)); }}
                  disabled={Boolean(savingDisposition || saving) || !quantities.length}
                >
                  {quantities.map((q) => <option key={q} value={q}>{q.toLocaleString("en-US")}</option>)}
                </select>
              </div>
              <p className="text-xs text-muted-foreground">Manufacturing recommendation at this quantity · {outcomeEstimate ? costDispositionBasisLabel(outcomeEstimate) : "no computed recommendation"}.</p>
              {inhouseError && (
                <p className="text-xs text-destructive" data-testid="record-disposition-route-block">
                  {inhouseError}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
              {COST_DISPOSITIONS.map((option) => {
                const selected = decision.user_disposition === option.key && !differentQuantity &&
                  (option.key === "supplier" ? !!basis?.supplier && !decision.supplier_basis_changed : sameRoute);
                const blockedOption = option.key === "supplier"
                  ? !quantities.includes(outcomeQty)
                  : !outcomeEstimate || (!!inhouseError && option.key === "inhouse");
                return (
                  <Button
                    key={option.key}
                    type="button"
                    size="sm"
                    variant={selected ? "primary" : "secondary"}
                    aria-pressed={selected}
                    data-testid={`record-disposition-${option.key}`}
                    disabled={Boolean(savingDisposition || saving) || blockedOption}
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
                  disabled={Boolean(savingDisposition || saving) || reviewingSupplier}
                  loading={savingDisposition === "withdraw"}
                  onClick={() => void saveDisposition(null, "withdraw")}
                >
                  Withdraw outcome
                </Button>
              )}
              </div>
              {reviewingSupplier && (
                <SupplierReview
                  recordId={decision.id}
                  meshHash={decision.mesh_hash}
                  quantity={outcomeQty}
                  approved={approved}
                  busy={Boolean(savingDisposition || saving)}
                  onCancel={() => setReviewingSupplier(false)}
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
                  disabled={!decision.user_disposition || !dispositionNoteDirty || noteLocked}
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
                    {approved && !warning && " The current approval applies to the saved note."}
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

        {decision.supplier_basis_changed && (
          <p role="note" className="rounded-[var(--radius-sm)] border border-warn-border bg-warn-bg p-3 text-sm text-warn">
            {staleText("supplier_basis_changed")}. Review the current terms and record the decision again before signing off.
          </p>
        )}

        {(decision.is_stale || decision.rates?.out_of_date) && (
          <div className="flex gap-2 rounded-[var(--radius-sm)] border border-warn-border bg-warn-bg p-3 text-sm text-warn">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            <div>
              <p className="font-medium">Re-cost before relying on this record.</p>
              <p className="mt-1 text-xs">
                {decision.rates?.out_of_date ? decision.rates.text : decision.stale_reason ?? "Governed assumptions changed"}
                {decision.stale_at && ` · ${formatDate(decision.stale_at)}`}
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

        {!approved && !warning && canMutate && (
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
                key={id}
                analysisId={id}
                kind="cost"
                shareUrl={decision.is_public ? decision.share_url : null}
                onShareChange={(url) => setDecision((current) =>
                  current?.id === id ? { ...current, is_public: !!url, share_url: url } : current
                )}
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
          setDecision((current) => (current?.id === id ? { ...current, ...patch } : current))
        }
      />

      <SavedCostDecisionView report={decision.result} />
    </div>
  );
}
