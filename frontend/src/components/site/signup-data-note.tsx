import Link from "next/link";

export function SignupDataNote() {
  return (
    <>
      By creating an account you agree to the <Link href="/terms">Terms</Link>. If enabled, customer sync sends your contact details, sign-in method and visit dates to Notion for support and follow-up. It excludes passwords and CAD files. Analytics is a separate choice.{" "}
      <Link href="/privacy#collect">See how we use your data</Link>.
    </>
  );
}
