import { accountHeaders } from "./workspace-binding.ts";

export const PHONE_WORKSPACE_CHANGED = "The signed-in account changed. Reload and check which account is open before verifying your number.";

/** Another tab can change the session between loading the page, sending a text and checking a code. */
export async function accountPhone(userId: number, body?: { phone: string; code?: string }) {
  const headers = accountHeaders(userId);
  const url = "/api/proxy/account/phone";
  const response = body
    ? await fetch(url + ("code" in body ? "/check" : "/start"), {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    : await fetch(url, { headers, cache: "no-store" });
  const data: { status?: string; phone?: unknown; code?: string; detail?: { code?: string } } | null = await response.json().catch(() => null);
  const workspaceChanged = response.status === 409 && (
    (data?.detail ?? data)?.code === "workspace_changed" || response.headers.get("X-ScaleCAD-Workspace-Changed") === "1"
  );
  return { ok: response.ok, data, workspaceChanged };
}
