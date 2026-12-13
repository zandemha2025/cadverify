"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { R } from "@/components/v4/routes";
import { V4_HELD_PART } from "@/components/v4/moments/landing";
import { setPendingFile } from "@/components/v4/pending-file";
import { CAD_ACCEPT } from "@/lib/cad-file";
import { browserPendingPartStore, holdPendingPart } from "@/lib/pending-part";
import { fileIssue, startStep } from "@/lib/site/file-start";
import { APP_HOME_HREF, SIGNUP_HREF } from "@/lib/site/navigation";
import { UI_V4 } from "@/lib/ui-v4-flag";
import { FORM_MAX_MB } from "@/lib/upload-limit";
import { SignupEmailForm } from "./signup-email-form";
import { useSiteSession } from "./site-shell";
import { UploadMark } from "./upload-mark";
import styles from "@/app/(site)/home.module.css";

export function HeroUpload() {
  const { user, siteKey, passwordSignup } = useSiteSession();
  const step = startStep(!!user, passwordSignup, !!siteKey);
  const router = useRouter();
  const picker = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [part, setPart] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, startTransition] = useTransition();

  const issueMessage = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) issueMessage.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  function choose(files: FileList | null) {
    if (!files?.length || busy || part || step === "managed") return;
    const issue = fileIssue(files, !!user);
    setError(issue);
    if (issue) return;
    const file = files[0];
    if (user) {
      startTransition(async () => {
        // Bind the file to this account across any authentication redirect.
        const held = await holdPendingPart(browserPendingPartStore(), file, user.email);
        if (!held) {
          setError("This browser couldn’t keep the file. Open ScaleCAD and choose it there.");
          return;
        }
        startTransition(() => router.push(UI_V4 ? V4_HELD_PART : APP_HOME_HREF));
      });
    } else if (step === "email") {
      setPart(file);
    } else {
      // No account yet. Hand the file to the next screen only in this tab.
      setPendingFile(file);
      startTransition(() => router.push(SIGNUP_HREF));
    }
  }

  return (
    <div
      className={`${styles.upload} ph-no-capture`}
      data-private
      data-dragging={dragging}
      onDragOver={(event) => {
        event.preventDefault();
        if (!part && step !== "managed" && event.dataTransfer.types.includes("Files")) setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        choose(event.dataTransfer.files);
      }}
    >
      {part ? (
        <div className={`${styles.email} cv-upload-signup`}>
          <strong dir="auto">{part.name}</strong>
          <p>Open the sign-in link in this browser to check your part.</p>
          <SignupEmailForm
            part={part}
            onRemove={() => {
              setPart(null);
              setError(null);
              requestAnimationFrame(() => trigger.current?.focus());
            }}
          />
        </div>
      ) : (
        <>
          <UploadMark />
          {step === "managed" ? (
            <>
              <Link className="cv-button" href="/login">Sign in to check a part <ArrowRight size={18} aria-hidden /></Link>
              <p>Use your organization’s account to open ScaleCAD.</p>
            </>
          ) : (
            <>
              <input
                ref={picker}
                type="file"
                hidden
                accept={CAD_ACCEPT}
                onChange={(event) => {
                  choose(event.currentTarget.files);
                  event.currentTarget.value = "";
                }}
              />
              <button
                type="button"
                className={`cv-button ${styles.choose}`}
                ref={trigger}
                onClick={() => picker.current?.click()}
                aria-describedby={error ? "file-issue file-types file-use" : "file-types file-use"}
                disabled={busy}
              >
                {busy ? "Opening…" : dragging ? "Drop your file here" : "Check my part"}
                <ArrowRight size={20} aria-hidden />
              </button>
              {error && (
                <p ref={issueMessage} id="file-issue" className={styles.error} role="alert">
                  {error}
                  {user && <> <Link href={UI_V4 ? R.check : APP_HOME_HREF}>Open workspace</Link></>}
                </p>
              )}
              <p id="file-types" className={styles.formats}>
                <span>Or drop a file here</span>
                STEP, STL or IGES · Up to {FORM_MAX_MB} MB
              </p>
              <p id="file-use" className={styles.privacy}>
                <LockKeyhole size={15} aria-hidden />
                <span>
                  {user ? "Your part will be saved in your workspace." : "Your file stays in this browser until you sign in."}{" "}
                  Only choose files you’re allowed to upload.
                </span>
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
