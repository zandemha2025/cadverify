import { phonePageAccess } from "./moments/phone-page-access.ts";
import { restrictDocument } from "../../lib/processors.ts";
import { API_BASE } from "../../lib/api-base.ts";

export type Usage = {
  plan: string;
  tier?: string;
  phone_verification_required: boolean;
  phone_verification_available?: boolean;
} & (
  | { unlimited: true; used: null; cap: null; remaining: null }
  | { unlimited: false; used: number; cap: number; remaining: number }
);

type Org = { org_id: string; name: string; org_role: string; is_active: boolean };
export type Orgs = { active: string; list: Org[]; accountCanWrite: boolean; mode: "standard" | "controlled" | "paused" };
export type UploadAccess = "pending" | "failed" | "unassigned" | "changed" | "viewer" | "phone" | "phone-unavailable" | "controlled" | "paused" | "ready";
type Access = { usage: Usage | null; orgs: Orgs | null; uploadAccess: UploadAccess };

export const initialAccess: Access = { usage: null, orgs: null, uploadAccess: "pending" };
export const accessNotice = {
  pending: "Checking upload access…",
  failed: "We couldn’t confirm your upload access.",
  unassigned: "This account doesn’t belong to a workspace.",
  changed: "Your active workspace changed. Open Home to continue in that workspace.",
  controlled: "This workspace only accepts files through controlled uploads. Ask your administrator which files you can share.",
  paused: "Your organization has paused uploads during an incident. Wait for your administrator to confirm when work can resume.",
  "phone-unavailable": "You need a phone check before your first free part. ScaleCAD can’t send a text message for this account right now.",
  viewer: null, phone: null, ready: null,
};

export function checkoutNotice({ usage, uploadAccess }: Access): string {
  if (uploadAccess === "pending") return "Checking your plan…";
  if (usage?.plan !== "pro" || uploadAccess === "failed" || uploadAccess === "changed") {
    return "We couldn’t confirm a new plan. Check billing before trying again.";
  }
  return usage.cap ? `Pro is active. ${usage.cap} checks a month.` : "Pro is active.";
}

export function allowanceNote(usage: Usage | null): string | null {
  if (usage?.unlimited) return "Checks aren’t counted on your plan.";
  if (usage?.remaining === 0) return "No new checks left. You can still recheck a file you’ve already checked.";
  return null;
}

export function reviewAllowance(usage: Usage | null): string {
  if (!usage) return "";
  return allowanceNote(usage) ?? "A new file uses 1 check. Rechecking the same name and contents uses none.";
}

function allowance(value: unknown): value is Usage {
  if (!value || typeof value !== "object") return false;
  const u = value as Partial<Usage>;
  if (phonePageAccess(u) === "failed" || typeof u.plan !== "string" || !u.plan.trim()) return false;
  if (u.unlimited === true) return u.cap === null && u.used === null && u.remaining === null;
  return u.unlimited === false && [u.used, u.cap, u.remaining].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
    && u.remaining != null && u.cap != null && u.remaining <= u.cap;
}

function memberships(value: unknown): Orgs | "unassigned" | null {
  if (!value || typeof value !== "object") return null;
  const { active_org_id: active, organizations: list, account_can_write: accountCanWrite, upload_mode: mode } = value as {
    active_org_id?: string | null; organizations?: Org[]; account_can_write?: unknown; upload_mode?: unknown;
  };
  if (active === null && Array.isArray(list) && list.length === 0) return "unassigned";
  if (typeof active !== "string" || !active.trim() || !Array.isArray(list)) return null;
  if (!list.every(o => o && typeof o.org_id === "string" && typeof o.name === "string" &&
    ["admin", "member", "viewer"].includes(o.org_role) && o.is_active === (o.org_id === active))) return null;
  if (typeof accountCanWrite !== "boolean") return null;
  if (mode !== "standard" && mode !== "controlled" && mode !== "paused") return null;
  return list.filter(o => o.is_active).length === 1 ? { active, list, accountCanWrite, mode } : null;
}

/** Existing files may be counted already, even at zero checks left. Only the server knows. */
export function uploadAccess(usageReply: unknown, orgReply: unknown, prior: Access = initialAccess): Access {
  const usage = allowance(usageReply) ? usageReply : null;
  const orgs = memberships(orgReply);
  if (prior.uploadAccess === "changed" || (prior.orgs && orgs && (orgs === "unassigned" || prior.orgs.active !== orgs.active))) {
    return { ...initialAccess, uploadAccess: "changed" };
  }
  if (orgs === "unassigned") return { ...initialAccess, uploadAccess: "unassigned" };
  if (!orgs && prior.orgs && prior.orgs.mode !== "standard") {
    // A failed membership read cannot restore the old part or confirm an admin's rights.
    return { usage: null, orgs: { ...prior.orgs, accountCanWrite: false }, uploadAccess: prior.orgs.mode };
  }
  if (!orgs) return { usage, orgs: prior.orgs, uploadAccess: "failed" };
  if (orgs.mode !== "standard") return { usage, orgs, uploadAccess: orgs.mode };
  if (!orgs.accountCanWrite || orgs.list.some(o => o.is_active && o.org_role === "viewer")) return { usage, orgs, uploadAccess: "viewer" };
  if (!usage) return { usage, orgs, uploadAccess: "failed" };
  return { usage, orgs, uploadAccess: phonePageAccess(usage) };
}

/** One refresh owns both answers. A late response cannot grant an older permission. */
export function accessReader(update: (access: Access) => void, request: (path: string, init: RequestInit) => Promise<Response> = fetch) {
  let current: AbortController | null = null;
  let last = initialAccess;
  let suspended = false;
  const cancel = () => {
    current?.abort();
    current = null;
  };
  function reportUnavailablePhone() {
    // A later phone page can see an outage before the next Home refresh.
    if (!last.usage || (last.uploadAccess !== "ready" && last.uploadAccess !== "phone")) return;
    cancel();
    last = { ...last, uploadAccess: "phone-unavailable",
      usage: { ...last.usage, phone_verification_required: true, phone_verification_available: false } };
    update(last);
  }
  async function refresh(showPending: boolean) {
    if (suspended || last.uploadAccess === "changed") return;
    cancel();
    const controller = new AbortController();
    current = controller;
    if (showPending && ["ready", "phone", "pending", "failed"].includes(last.uploadAccess)) {
      update({ ...last, usage: last.uploadAccess === "failed" ? null : last.usage, uploadAccess: "pending" });
    }
    const timer = setTimeout(() => controller.abort(), 15_000);
    const read = async (path: string) => {
      try {
        const res = await request(path, { cache: "no-store", signal: controller.signal });
        return res.ok ? await res.json() : null;
      } catch {
        return null;
      }
    };
    const quota = read("/api/auth/me/usage");
    const membership = read(API_BASE + "/orgs").then((reply) => {
      if (current === controller && (reply?.nonessential_processors !== true || reply.upload_mode !== "standard")) {
        restrictDocument();
      }
      return reply;
    });
    const [usage, orgs] = await Promise.all([quota, membership]);
    clearTimeout(timer);
    if (current !== controller) return;
    current = null;
    last = uploadAccess(usage, orgs, last);
    update(last);
  }
  return {
    refresh: () => refresh(true),
    // Only the two access reads belong to this visit. Uploads can keep running.
    suspend: () => {
      suspended = true;
      cancel();
    },
    // Coming back from a native file picker must not unmount its input.
    resume: () => {
      suspended = false;
      if (!current) return refresh(false);
    },
    reportUnavailablePhone,
    cancel,
  };
}
