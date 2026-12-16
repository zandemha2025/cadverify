import { phonePageAccess } from "../../components/v4/moments/phone-page-access.ts";
import type { OrganizationAccess, OrganizationRole } from "../organization-access.ts";

/** The server decides which files have already used a check, including at zero remaining. */
export function verifyCheckAccess(
  mode: OrganizationAccess["uploadMode"],
  role: OrganizationRole | undefined,
  allowance: unknown,
  phoneChallenge = false,
) {
  if (mode === "controlled" || mode === "paused") return mode;
  if (mode !== "standard" || !role) return "failed";
  if (role === "viewer") return "viewer";
  if (allowance === undefined) return "pending";
  if (!allowance || typeof allowance !== "object") return "failed";
  const access = phonePageAccess(allowance);
  if (!phoneChallenge || access !== "ready") return access;
  return phonePageAccess({ ...allowance, phone_verification_required: true });
}
