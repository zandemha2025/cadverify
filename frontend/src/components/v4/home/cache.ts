const TTL = 30_000;
const cache = new Map<string, { at: number; p: Promise<unknown> }>();
const listeners = new Set<() => void>();

export function cached<T>(path: string, fresh: boolean, read: () => Promise<T>): Promise<T> {
  const hit = cache.get(path);
  if (!fresh && hit && Date.now() - hit.at < TTL) return hit.p as Promise<T>;
  const p = read();
  cache.set(path, { at: Date.now(), p });
  p.catch(() => {
    if (cache.get(path)?.p === p) cache.delete(path);
  });
  return p;
}

export function forget(prefix: string): void {
  for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k);
}

export function onSavedPartsChanged(refresh: () => void) {
  listeners.add(refresh);
  return () => { listeners.delete(refresh); };
}

/** Drop the old lists even when Home is away. A mounted Home can read them again immediately. */
export function invalidateSavedParts(): void {
  forget("/catalog");
  forget("/cost-decisions");
  for (const refresh of listeners) refresh();
}
