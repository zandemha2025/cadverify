import type { Metadata } from "next";
import { headers } from "next/headers";
import { ForgotPasswordForm } from "./forgot-password-form";
import { UI_V4 } from "@/lib/ui-v4-flag";
import { challengeSiteKey, passwordAccess } from "@/lib/public-signup";
import { V4ForgotPassword } from "@/components/v4/moments/password-reset";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Forgot password — ScaleCAD" };

export default async function ForgotPasswordPage() {
  const { signIn: passwordEnabled } = passwordAccess(process.env);
  const siteKey = passwordEnabled
    ? challengeSiteKey(process.env.TURNSTILE_SITE_KEY, process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY)
    : "";
  if (UI_V4) return <V4ForgotPassword siteKey={siteKey} nonce={(await headers()).get("x-nonce") || undefined} />;
  return <ForgotPasswordForm siteKey={siteKey} nonce={(await headers()).get("x-nonce") || undefined} />;
}
