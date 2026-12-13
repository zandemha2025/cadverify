import Link from "next/link";

export function SignupDataNote() {
  return (
    <>
      By creating an account you agree to the <Link href="/terms">Terms</Link>. If customer sync is enabled, ScaleCAD sends contact and sign-in details to Notion for support and follow-up. Your analytics choices are separate.{" "}
      <Link href="/privacy#collect">See how we use your data</Link>.
    </>
  );
}
