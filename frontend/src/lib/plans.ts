import { backendUrl } from "./api-base.ts";
import { parsePlans, type Plans } from "./billing.ts";

async function readPlans(): Promise<unknown> {
  try {
    const res = await fetch(backendUrl("/billing/plans"), {
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(1_500),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export async function getPlans(): Promise<Plans> {
  return parsePlans(await readPlans());
}

export type SignupLimits = { work: number | null; personal: number | null; phoneRequired?: boolean | null; phoneAvailable?: boolean };

// Billing has display defaults. Only a confirmed limit belongs on a signup form.
export async function getSignupLimits(): Promise<SignupLimits> {
  const body = await readPlans() as { free?: Partial<Plans["free"]> & { phone_verification_required?: unknown; phone_verification_available?: unknown } } | null;
  const limit = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
  const phone = body?.free?.phone_verification_required;
  const available = body?.free?.phone_verification_available;
  return {
    work: limit(body?.free?.work_checks),
    personal: limit(body?.free?.personal_checks),
    phoneRequired: typeof phone === "boolean" ? phone : null,
    ...(typeof available === "boolean" && { phoneAvailable: available }),
  };
}
