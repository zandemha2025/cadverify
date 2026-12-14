"use client";

import * as React from "react";
import { mountTurnstile, type ChallengePhase } from "./turnstile";

export function TurnstileWidget({
  siteKey,
  nonce,
  resetSignal,
  onToken,
  theme = "dark",
}: {
  siteKey: string;
  nonce?: string;
  resetSignal: number;
  onToken: (token: string | null) => void;
  theme?: "dark" | "light";
}) {
  const container = React.useRef<HTMLDivElement>(null);
  const [phase, setPhase] = React.useState<ChallengePhase>("loading");
  const [attempt, retry] = React.useState(0);
  const onTokenRef = React.useRef(onToken);

  React.useEffect(() => {
    onTokenRef.current = onToken;
  }, [onToken]);

  React.useEffect(() => {
    if (!container.current) return;
    return mountTurnstile(container.current, { siteKey, nonce, theme }, (token, state) => {
      onTokenRef.current(token);
      setPhase(state);
    });
  }, [siteKey, nonce, theme, attempt, resetSignal]);

  const blocked = phase === "failed" || phase === "expired";
  return (
    <div role="group" aria-label="Security check" style={{ minHeight: 65, minWidth: 0 }}>
      {phase === "loading" && <p role="status">Loading security check…</p>}
      <div ref={container} hidden={blocked} />
      {blocked && (
        <>
          <p role="alert" style={{ overflowWrap: "anywhere" }}>
            {phase === "expired"
              ? "The security check expired. Try again to continue."
              : "The security check couldn’t load. Check your connection and allow challenges.cloudflare.com, then try again."}
          </p>
          <button type="button" style={{ minHeight: 44, textDecoration: "underline" }}
            onClick={() => {
              setPhase("loading");
              retry(value => value + 1);
            }}>
            Retry security check
          </button>
        </>
      )}
    </div>
  );
}
