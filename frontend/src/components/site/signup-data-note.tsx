import Link from "next/link";

export function SignupDataNote() {
  return (
    <p data-signup-notice="" style={{ margin: 0, fontSize: 13, lineHeight: 1.4 }}>
      If enabled, customer sync sends your contact details, sign-in method and visit dates to Notion for support and follow-up.
      It excludes passwords and CAD files. Analytics is a separate choice.
      By signing up, you agree to the <Link href="/terms" style={{ textDecoration: "underline" }}>Terms</Link>.
    </p>
  );
}
