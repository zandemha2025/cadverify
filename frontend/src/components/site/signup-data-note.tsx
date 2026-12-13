import Link from "next/link";

/**
 * Said at sign-up (it-13): the Terms and Privacy, and plainly where account
 * details go whatever the privacy choices (ScaleCAD's customer list in Notion).
 */
export function SignupDataNote() {
  return (
    <>
      By creating an account you agree to the <Link href="/terms">Terms</Link>. ScaleCAD stores your name, email and any
      phone number you provide in Notion for support and follow-up, regardless of your analytics choices.{" "}
      <Link href="/privacy#collect">See how we use your data</Link>.
    </>
  );
}
