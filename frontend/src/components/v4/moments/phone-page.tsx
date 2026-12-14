"use client";

/** A held file opens for review. Only "Check it" can submit the file. */
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { workspaceFetchRequired } from "@/lib/workspace-binding";
import { safeLocalPath } from "@/lib/safe-return-path";
import { R } from "../routes";
import { UploadHold, useShell } from "../shell";
import { Empty, World } from "../ui";
import { PageError } from "./banners";
import { useWaitingPartName } from "./held-part";
import { PhoneGateView } from "./phone-gate";
import { phonePageAccess } from "./phone-page-access";
import "./moments.css";

export function PhonePage() {
  const router = useRouter();
  const { pickFile, reportUnavailablePhone } = useShell();
  const fileName = useWaitingPartName();
  const [access, setAccess] = React.useState<ReturnType<typeof phonePageAccess> | null>(null);
  const [next, setNext] = React.useState("");
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    setNext(safeLocalPath(new URLSearchParams(window.location.search).get("next"), ""));
  }, []);

  React.useEffect(() => {
    let live = true;
    workspaceFetchRequired("/api/auth/me/usage", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((reply: unknown) => {
        if (!live) return;
        const access = phonePageAccess(reply);
        if (access === "phone-unavailable") reportUnavailablePhone();
        setAccess(access);
      })
      .catch(() => live && setAccess("failed"));
    return () => {
      live = false;
    };
  }, [attempt, reportUnavailablePhone]);

  const checkHeldPart = R.check + "?held=1";

  function openPart() {
    if (fileName) router.push(checkHeldPart);
    else if (next) router.push(next);
    else pickFile();
  }

  React.useEffect(() => {
    if (access === "ready" && fileName) router.replace(checkHeldPart);
  }, [access, fileName, router, checkHeldPart]);

  if (access === "phone-unavailable") return <UploadHold reason={access} />;
  if (access === "failed")
    return (
      <World label="Verify your phone">
        <div className="mo-pagefail">
          <PageError message="Your plan and phone status didn’t load. Nothing was changed." onRetry={() => setAttempt((n) => n + 1)} />
        </div>
      </World>
    );
  if (!access || fileName === undefined || (access === "ready" && fileName))
    return (
      <World label="Verify your phone">
        <div className="mo-pagefail" role="status">
          <span className="smeta">{fileName ? "Opening your part…" : "Loading…"}</span>
        </div>
      </World>
    );
  if (access === "ready")
    return (
      <World label="Phone check">
        <div className="mo-pagefail">
          <div className="panel" style={{ width: "min(520px,100%)" }}>
            <Empty
              title="No phone check needed"
              actions={
                <>
                  <button className="btn ink sm" type="button" onClick={pickFile}>
                    Check a part
                  </button>
                  <Link className="btn sm" href={next || R.home}>
                    {next ? "Continue" : "Home"}
                  </Link>
                </>
              }
            >
              Your number is already verified or your plan doesn’t need one.
            </Empty>
          </div>
        </div>
      </World>
    );
  return (
    <PhoneGateView
      fileName={fileName}
      onVerified={() => {}}
      onContinue={openPart}
      continueLabel={fileName ? "Review part" : next ? "Continue" : "Check a part"}
    />
  );
}
