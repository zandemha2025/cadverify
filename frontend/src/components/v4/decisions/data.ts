"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE } from "@/lib/api-base";
import { explain } from "./domain";
import { useShell } from "../shell";

export class RequestProblem extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function readJson<T>(url: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
    ...opts,
  });
  const result = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new RequestProblem(res.status, explain(res.status, result));
  if (result === null && res.status !== 204) throw new Error("Missing response");
  return result as T;
}

/** A draft in an old tab must never move to another organization with the session. */
export function useRequests() {
  const org = useShell().organization?.org_id;
  const resource = useCallback(
    (path: string) => {
      if (!org) throw new RequestProblem(409, "Select an organization and reload the page.");
      if (!/^\/[a-z]/.test(path) || path.includes("..") || path.includes("#"))
        throw new Error("Invalid request path");
      return API_BASE + path + (path.includes("?") ? "&" : "?") + "expected_organization=" + encodeURIComponent(org);
    },
    [org],
  );
  function call<T>(path: string, opts: RequestInit = {}) {
    return readJson<T>(resource(path), opts);
  }
  function submit<T>(path: string, body: unknown, method = "POST") {
    return call<T>(path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  }
  return { call, submit, resource };
}

function describe(error: unknown) {
  if (error instanceof RequestProblem) return error;
  return new RequestProblem(
    0,
    navigator.onLine === false
      ? "You’re offline. Reconnect and try again."
      : "The response didn’t arrive. Check for an existing result before you retry.",
  );
}

type ReadResult<T> = { key: string; value: T | null; error: RequestProblem | null };

/** Never render a late result from a different organization, record, page or filter. */
export function useRead<T>(path: string | null, revision = 0) {
  const { organization } = useShell();
  const { resource } = useRequests();
  const [attempt, setAttempt] = useState(0);
  const [revalidation, refresh] = useState(0);
  const key = path && organization ? JSON.stringify([organization.org_id, path, revision, attempt]) : null;
  const [response, set] = useState<ReadResult<T> | null>(null);
  useEffect(() => {
    if (!key || !path) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort("timeout"), 30_000);
    let active = true;
    readJson<T>(resource(path), { signal: controller.signal })
      .then(
        (value) => {
          if (active) set({ key, value, error: null });
        },
        (error) => {
          if (active) set({ key, value: null, error: describe(error) });
        },
      )
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [key, path, revalidation, resource]);
  const current = response?.key === key ? response : null;
  return {
    data: current?.value ?? null,
    error: current?.error ?? null,
    loading: !!path && !current,
    retry: useCallback(() => setAttempt((n) => n + 1), []),
    revalidate: useCallback(() => refresh((n) => n + 1), []),
  };
}

/** Keep a retry token for an interrupted save, never a copy of the entered values on disk. */
export function useOperation() {
  const api = useRequests();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RequestProblem | null>(null);
  const pending = useRef(false);
  const last = useRef<{ body: string; id: string } | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  async function run<T>(action: () => Promise<T>, complete: (value: T) => void) {
    if (pending.current) return;
    pending.current = true;
    const token = generation.current;
    setError(null);
    setBusy(true);
    try {
      const result = await action();
      if (token === generation.current) {
        last.current = null;
        complete(result);
      }
    } catch (err) {
      if (token === generation.current) setError(describe(err));
    } finally {
      pending.current = false;
      if (token === generation.current) setBusy(false);
    }
  }
  function send<T>(path: string, body: object, complete: (result: T) => void, method = "POST", key = "command_id") {
    const signature = JSON.stringify([method, path, body]);
    if (last.current?.body !== signature) last.current = { body: signature, id: crypto.randomUUID() };
    const values = { ...body, [key]: last.current.id };
    return run(() => api.submit<T>(path, values, method), complete);
  }
  return { ...api, busy, error, run, send, clear: () => setError(null) };
}
