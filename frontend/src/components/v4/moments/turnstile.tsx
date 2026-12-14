"use client";

import { TurnstileWidget } from "@/components/auth/turnstile-widget";

export function SecurityCheck({
  siteKey,
  nonce,
  resetSignal,
  onToken,
  verified,
}: {
  siteKey: string;
  nonce?: string;
  resetSignal: number;
  onToken: (token: string | null) => void;
  verified: boolean;
}) {
  return (
    <div className="mo-tsw">
      <span className="row">
        <span>Security check</span>
        <span className={verified ? "ok" : undefined} aria-live="polite">
          {verified ? "Verified" : "Confirm you’re human"}
        </span>
      </span>
      <TurnstileWidget siteKey={siteKey} nonce={nonce} resetSignal={resetSignal} onToken={onToken} theme="light" />
    </div>
  );
}
