"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE } from "@/lib/api-base";
import { browserWorkspace, workspaceFetchRequired } from "@/lib/workspace-binding";
import { useAuth } from "@/components/ui/auth-provider";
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

// Another request can close the workspace while this body is still arriving.
function requireWorkspace() {
  if (!browserWorkspace.identity())
    throw new RequestProblem(409, "Your workspace changed. Reopen Home before continuing.");
}

export async function requestResource(url: string, timeoutMs: number, opts: RequestInit = {}) {
  const response = await workspaceFetchRequired(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
    ...opts,
  });
  requireWorkspace();
  return response;
}

export async function readBlob(response: Response) {
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    requireWorkspace();
    throw new RequestProblem(response.status, explain(response.status, error));
  }
  const blob = await response.blob();
  requireWorkspace();
  return blob;
}

async function readJson<T>(url: string, opts: RequestInit = {}): Promise<T> {
  const res = await requestResource(url, 120_000, opts);
  const result = res.status === 204 ? null : await res.json().catch(() => null);
  requireWorkspace();
  if (!res.ok) throw new RequestProblem(res.status, explain(res.status, result));
  if (result === null && res.status !== 204) throw new Error("Missing response");
  return result as T;
}

/** Keep an old tab's work tied to the user and organization that opened it. */
export function useRequests() {
  const org = useShell().organization?.org_id;
  const actor = useAuth().user?.id;
  const resource = useCallback(
    (path: string) => {
      if (!org) throw new RequestProblem(409, "Select an organization and reload the page.");
      if (!actor) throw new RequestProblem(401, "Sign in and reload the page.");
      if (!/^\/[a-z]/.test(path) || path.includes("..") || path.includes("#"))
        throw new Error("Invalid request path");
      const scope = new URLSearchParams({ expected_organization: org, expected_actor_id: String(actor) });
      return API_BASE + path + (path.includes("?") ? "&" : "?") + scope;
    },
    [org, actor],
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
  const actor = useAuth().user?.id;
  const { resource } = useRequests();
  const [attempt, setAttempt] = useState(0);
  const [revalidation, refresh] = useState(0);
  const key =
    path && organization && actor ? JSON.stringify([actor, organization.org_id, path, revision, attempt]) : null;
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
        requireWorkspace();
        complete(result);
        last.current = null;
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
