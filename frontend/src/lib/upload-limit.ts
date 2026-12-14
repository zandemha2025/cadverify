/**
 * Transfer ceilings. The API reports separate processing limits for the
 * current web process and recently reporting workers in check-capacity.ts.
 */
const MIB = 1024 * 1024;

export const CAD_MAX_MB = 2048;
export const CAD_MAX_BYTES = CAD_MAX_MB * MIB;

export const CAD_LIMIT = "uploads up to 2 GB. Processing limits vary by file type.";

/** From this size a check uploads straight to storage and runs on the worker. */
export const STORED_CHECK_FROM_MB = 20;
export const STORED_CHECK_FROM_BYTES = STORED_CHECK_FROM_MB * MIB;

/** A web request's own upload limit (MAX_UPLOAD_MB). */
export const FORM_MAX_MB = 100;
export const FORM_MAX_BYTES = FORM_MAX_MB * MIB;

/** "1.4 GB", "650 MB", "400 KB" (binary units, as the API counts). */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  if (bytes < MIB) return `${Number((bytes / 1024).toFixed(1))} KB`;
  if (bytes >= 1024 * MIB) {
    const g = bytes / (1024 * MIB);
    return `${g >= 10 ? Math.round(g) : g.toFixed(1)} GB`;
  }
  const mb = bytes / MIB;
  return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function overCadLimit(size: number): boolean {
  return size > CAD_MAX_BYTES;
}

/** The line for a picked file that's too large. */
export function overCadLimitText(sizeBytes: number): string {
  return `${sizeText(sizeBytes)}, over the 2 GB limit for one file`;
}

/** Over what a web request takes (for the steps that send the file again). */
export function overFormLimit(size: number): boolean {
  return size > FORM_MAX_BYTES;
}
