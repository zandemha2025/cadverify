import { ACCOUNT_HEADER, WORKSPACE_HEADER, browserWorkspace } from "../../../lib/workspace-binding.ts";

export type ActionWorkspace = NonNullable<ReturnType<typeof browserWorkspace.identity>>;
export const workspaceChanged = {
  ok: false,
  workspaceChanged: true,
  error: "Your workspace changed. Reopen Home and check your account before continuing.",
} as const;

// The backend checks both values against the signed session and active membership.
export function actionHeaders(expected: ActionWorkspace) {
  if (!expected || !Number.isSafeInteger(expected.userId) || expected.userId <= 0 ||
      typeof expected.orgId !== "string" || !/^[A-Za-z0-9_-]+$/.test(expected.orgId)) return null;
  return { [ACCOUNT_HEADER]: String(expected.userId), [WORKSPACE_HEADER]: expected.orgId };
}

export async function inWorkspace<T extends { ok: boolean }>(submit: (expected: ActionWorkspace) => Promise<T>) {
  const expected = browserWorkspace.identity();
  if (!expected) return workspaceChanged;
  const result = await submit(expected);
  if ("workspaceChanged" in result && result.workspaceChanged) browserWorkspace.stop();
  return browserWorkspace.identity() ? result : workspaceChanged;
}
