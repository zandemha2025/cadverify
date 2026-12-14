/**
 * Batch API client -- create, progress, items, CSV export, cancel, list.
 *
 * Shared by the legacy batch screens and the workspace-bound v4 shell.
 */

import { API_BASE } from "../api-base";
import { browserWorkspace, UNCONFIRMED_WORKSPACE, workspaceFetch, workspaceFetchRequired } from "../workspace-binding";
import {
  apiProblemDetail,
  apiRecoveryMessage,
  networkRecoveryMessage,
} from "../api-recovery";
import {
  acceptedBatchFromErrorPayload,
  analysisPageHref,
} from "../recovery-records";
import {
  getUploadCapabilities,
  finalizeDirectUploadAttempt,
  uploadBatchZipDirect,
  type UploadProgress,
} from "./direct-upload";

export { analysisPageHref };
export type { UploadProgress } from "./direct-upload";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

export interface BatchCreateResponse {
  batch_id: string;
  status: string;
  status_url: string;
}

export class BatchApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly acceptedBatch?: BatchCreateResponse;

  constructor(
    message: string,
    status: number,
    code?: string,
    acceptedBatch?: BatchCreateResponse,
  ) {
    super(message);
    this.name = "BatchApiError";
    this.status = status;
    this.code = code;
    this.acceptedBatch = acceptedBatch;
  }
}

export interface BatchProgress {
  batch_ulid: string;
  status:
    | "pending"
    | "extracting"
    | "processing"
    | "completed"
    | "failed"
    | "cancelled";
  input_mode: "zip" | "s3" | "direct_upload";
  total_items: number;
  completed_items: number;
  failed_items: number;
  skipped_items: number;
  pending_items: number;
  concurrency_limit: number;
  created_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  /** The pace the run is going at now, measured from its own parts (null until a few have finished). */
  pace_per_hour?: number | null;
  /** Time left at that pace, in seconds. */
  eta_seconds?: number | null;
  /** "measuring" until 10 parts or 10 minutes have finished since the run (re)started; "stalled" with none in 30 minutes. */
  pace_state?: "measuring" | "stalled" | "measured" | null;
  /** A catalog run's files counted as its page counts them (op-28). */
  run_counts?: import("@/components/v4/many/batch-model").RunCountsWire | null;
}

export interface BatchItem {
  item_ulid: string;
  filename: string;
  status: string;
  priority: string;
  analysis_id: number | null;
  analysis_url: string | null;
  verdict: string | null;
  best_process: string | null;
  issue_count: number | null;
  error_message: string | null;
  duration_ms: number | null;
  created_at: string | null;
}

export interface PortfolioVerdict {
  batch_id: string; verdict: "pass" | "issues" | "fail" | "incomplete";
  total_items: number; completed_items: number; pass_items: number; issues_items: number;
  fail_items: number; processing_failed_items: number; skipped_items: number; basis: string;
}

export interface BatchItemsResponse {
  batch_id: string;
  items: BatchItem[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface BatchSummaryRow {
  batch_ulid: string;
  status: string;
  job_type?: string;
  /** A catalog run's name (its ZIP's, else its parts list's). */
  name?: string | null;
  total_items: number;
  completed_items: number;
  failed_items: number;
  skipped_items: number;
  /** A catalog run's files counted as its page counts them (op-28). */
  run_counts?: import("@/components/v4/many/batch-model").RunCountsWire | null;
  created_at: string | null;
}

export interface BatchListResponse {
  batches: BatchSummaryRow[];
  next_cursor: string | null;
  has_more: boolean;
}

/* ------------------------------------------------------------------ */
/*  Fetch helper — same-origin proxy (session cookie sent automatically) */
/* ------------------------------------------------------------------ */

async function apiFetch(
  url: string,
  options: RequestInit = {},
  send = workspaceFetch,
): Promise<Response> {
  let res: Response;
  try {
    res = await send(url, options);
  } catch {
    throw new Error(networkRecoveryMessage("batch"));
  }

  if (!res.ok) {
    const payload = await res.json().catch(() => ({ detail: res.statusText }));
    const body = payload as {
      detail?: {
        code?: string;
      } | string;
      code?: string;
    };
    const detail = body.detail;
    const code = detail && typeof detail === "object" ? detail.code : body.code;
    if (res.status === 409 && code === "batch_options_changed") {
      throw new BatchApiError(apiProblemDetail(payload) ?? "Check Batches for the original job before choosing the ZIP again.", res.status, code);
    }
    const acceptedBatch = acceptedBatchFromErrorPayload(payload);
    throw new BatchApiError(
      apiRecoveryMessage({
        status: res.status,
        payload,
        resource: "batch",
        retryAfter: res.headers.get("retry-after"),
      }),
      res.status,
      code,
      acceptedBatch,
    );
  }

  return res;
}

async function apiFetchJson<T>(
  url: string,
  options: RequestInit = {},
  send = workspaceFetch,
): Promise<T> {
  const res = await apiFetch(url, options, send);
  return res.json() as Promise<T>;
}

/* ------------------------------------------------------------------ */
/*  API functions                                                      */
/* ------------------------------------------------------------------ */

/**
 * Create a batch from a ZIP file upload.
 * Uses FormData -- browser sets Content-Type with boundary automatically.
 */
export interface CreateBatchOptions {
  /** A v4 caller must never fall back to a legacy upload before binding. */
  requireWorkspace?: boolean;
  webhookUrl?: string;
  webhookSecret?: string;
  manifest?: File;
  concurrencyLimit?: number;
  onUploadProgress?: (progress: UploadProgress) => void;
}

function reportUploadProgress(
  options: CreateBatchOptions | undefined,
  progress: UploadProgress,
): void {
  try {
    options?.onUploadProgress?.(progress);
  } catch {
    // Presentation callbacks must not interrupt or orphan an upload.
  }
}

export async function createBatch(
  file: File,
  options?: CreateBatchOptions,
): Promise<BatchCreateResponse> {
  if (options?.webhookUrl && !options.webhookSecret?.trim()) {
    throw new Error("A webhook signing secret is required when a webhook URL is provided.");
  }
  reportUploadProgress(options, {
    stage: "checking",
    percent: null,
    uploadedBytes: 0,
    totalBytes: file.size,
  });
  // Fail closed when capability discovery itself is unavailable (including
  // rollout 404/501). Only an explicit direct_upload:false response authorizes
  // the legacy multi-GB proxied FormData path.
  const bound = options?.requireWorkspace || browserWorkspace.identity() !== null;
  const send = bound ? workspaceFetchRequired : workspaceFetch;
  const capabilities = await getUploadCapabilities((url, init) => send(String(url), init));

  const formData = new FormData();
  let finishUpload: (() => void) | undefined;
  if (capabilities.direct_upload) {
    if (bound) {
      // The native uploader confirms membership before hashing, scopes resume
      // records to the workspace and validates the destination and receipt.
      const { uploadPart, forgetResume } = await import("./part-upload");
      const uploaded = await uploadPart(file, ({ phase, done, total }) => {
        reportUploadProgress(options, {
          stage: phase === "finishing" ? "completing" : phase,
          percent: total ? Math.floor(100 * done / total) : null,
          uploadedBytes: phase === "hashing" ? 0 : done,
          totalBytes: total,
        });
      }, undefined, "batch_zip", {
        kind: "batch", manifest: options?.manifest,
        concurrencyLimit: options?.concurrencyLimit, webhook: !!options?.webhookUrl,
      });
      formData.append("direct_upload_id", uploaded.uploadId);
      finishUpload = () => forgetResume(uploaded.resumeKey);
    } else {
      const id = await uploadBatchZipDirect(file, { onProgress: options?.onUploadProgress });
      formData.append("direct_upload_id", id);
      finishUpload = () => finalizeDirectUploadAttempt(file);
    }
    reportUploadProgress(options, {
      stage: "creating",
      percent: 100,
      uploadedBytes: file.size,
      totalBytes: file.size,
    });
  } else {
    formData.append("file", file);
    reportUploadProgress(options, {
      stage: "proxying",
      percent: null,
      uploadedBytes: 0,
      totalBytes: file.size,
    });
  }

  if (options?.webhookUrl) {
    formData.append("webhook_url", options.webhookUrl);
    formData.append("webhook_secret", options.webhookSecret!);
  }
  if (options?.manifest) {
    formData.append("manifest", options.manifest);
  }
  if (options?.concurrencyLimit != null) {
    formData.append("concurrency_limit", String(options.concurrencyLimit));
  }

  if (bound && (!capabilities.direct_upload || options?.manifest) && !(await browserWorkspace.confirmUpload())) {
    const message = capabilities.direct_upload
      ? "The ZIP uploaded, but we couldn’t confirm your workspace. The manifest wasn’t sent. Reopen Home and try again."
      : UNCONFIRMED_WORKSPACE;
    throw new BatchApiError(message, 409, "access_unconfirmed");
  }
  try {
    const result = await apiFetchJson<BatchCreateResponse>(`${API_BASE}/batch`, {
      method: "POST",
      body: formData,
    }, send);
    finishUpload?.();
    return result;
  } catch (error) {
    // The server confirmed this upload belongs to a different job. Network
    // errors and ordinary conflicts still need the original key for recovery.
    if (error instanceof BatchApiError && error.status === 409 && error.code === "batch_options_changed") finishUpload?.();
    throw error;
  }
}

/**
 * Get batch progress with exact durable item-state counters.
 */
export async function getBatchProgress(
  batchId: string,
): Promise<BatchProgress> {
  return apiFetchJson<BatchProgress>(`${API_BASE}/batch/${batchId}`);
}

/**
 * Get paginated batch items with optional status filter.
 */
export async function getBatchItems(
  batchId: string,
  options?: { status?: string; cursor?: string; limit?: number },
): Promise<BatchItemsResponse> {
  const url = new URL(`${API_BASE}/batch/${batchId}/items`, window.location.origin);
  if (options?.status) url.searchParams.set("status", options.status);
  if (options?.cursor) url.searchParams.set("cursor", options.cursor);
  if (options?.limit) url.searchParams.set("limit", String(options.limit));

  return apiFetchJson<BatchItemsResponse>(url.toString());
}

export async function getPortfolioVerdict(batchId: string): Promise<PortfolioVerdict> {
  return apiFetchJson<PortfolioVerdict>(`${API_BASE}/batch/${batchId}/portfolio-verdict`);
}

/**
 * Download batch results as CSV blob.
 */
export async function downloadBatchCsv(batchId: string): Promise<Blob> {
  const res = await apiFetch(`${API_BASE}/batch/${batchId}/results/csv`);
  return res.blob();
}

/**
 * Cancel a batch -- skips pending items.
 */
export async function cancelBatch(
  batchId: string,
): Promise<{ batch_id: string; status: string }> {
  return apiFetchJson<{ batch_id: string; status: string }>(
    `${API_BASE}/batch/${batchId}/cancel`,
    { method: "POST" },
  );
}

/**
 * List user's batches (paginated, most recent first).
 */
export async function listBatches(options?: {
  cursor?: string;
  limit?: number;
}): Promise<BatchListResponse> {
  const url = new URL(`${API_BASE}/batches`, window.location.origin);
  if (options?.cursor) url.searchParams.set("cursor", options.cursor);
  if (options?.limit) url.searchParams.set("limit", String(options.limit));

  return apiFetchJson<BatchListResponse>(url.toString());
}
