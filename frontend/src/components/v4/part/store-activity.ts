/** Only work this tab still owns blocks a workspace change. A submitted
 * server job can continue after navigation and reappear in its own workspace. */
const localWork = new Set<symbol>();

export function beginLocalWork() {
  const token = Symbol();
  localWork.add(token);
  return () => { localWork.delete(token); };
}

export async function trackLocalWork<T>(work: () => Promise<T>): Promise<T> {
  const finish = beginLocalWork();
  try {
    return await work();
  } finally {
    finish();
  }
}

export function switchBlockReason(): string | null {
  return localWork.size ? "Wait for the check or upload in this tab to finish, then switch organizations." : null;
}
