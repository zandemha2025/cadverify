"use client";

import { useState } from "react";
import { createPartSubmission, PartStorageError } from "@/lib/pending-part";

type Method = "password" | "link";

export function usePartSubmission() {
  const [form] = useState(() => createPartSubmission());
  const [method, setMethod] = useState<Method | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function post(kind: Method, file: File | null, email: string, send: () => Promise<Response>) {
    if (form.active) return;
    setMethod(kind);
    setProblem(null);
    try {
      return await form.post(file, email, send);
    } catch (error) {
      if (!(error instanceof PartStorageError)) throw error;
      setProblem(error.message);
    } finally {
      if (!form.active) setMethod(null);
    }
  }

  async function reset() {
    try {
      await form.reset();
      setMethod(null);
      setProblem(null);
      return true;
    } catch (error) {
      if (!(error instanceof PartStorageError)) throw error;
      setProblem(error.message);
      return false;
    }
  }

  return { post, reset, method, busy: method !== null, problem };
}
