import type { Metadata } from "next";
import "./site.css";
import { siteFonts } from "@/lib/site/fonts";
import { DemoVisit } from "@/components/site/demo-visit";
import { SiteSessionBoundary } from "@/components/site/site-session";

export const metadata: Metadata = {
  title: "ScaleCAD — Manufacturing checks for 3D parts",
  description: "Check a 3D model for manufacturing problems and compare the estimated cost of different methods.",
};

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <SiteSessionBoundary>
      <DemoVisit>
        <div className={`cv-site ${siteFonts}`}>{children}</div>
      </DemoVisit>
    </SiteSessionBoundary>
  );
}
