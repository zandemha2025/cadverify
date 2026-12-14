import type { Metadata } from "next";
import { UI_V4 } from "@/lib/ui-v4-flag";
import { V4AuthLayout } from "@/components/v4/moments/auth-layout";
import "../(site)/site.css";
import { siteFonts } from "@/lib/site/fonts";
import { SiteSessionBoundary } from "@/components/site/site-session";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  if (UI_V4) return <V4AuthLayout>{children}</V4AuthLayout>;
  return <SiteSessionBoundary><div className={`cv-site ${siteFonts}`}>{children}</div></SiteSessionBoundary>;
}
