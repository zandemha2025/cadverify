"use client";

import { useState } from "react";
import { accountSubmit } from "@/lib/account-submit";

type Method = "password" | "link";

export function useAuthSubmission() {
  const [form] = useState(accountSubmit);
  const [method, setMethod] = useState<Method | null>(null);
  async function post(kind: Method, send: () => Promise<Response>) {
    if (form.active) return;
    setMethod(kind);
    try {
      return await form.send(send);
    } finally {
      if (!form.active) setMethod(null);
    }
  }
  function reset() {
    form.reset();
    setMethod(null);
  }
  return { post, reset, method, busy: method !== null };
}
