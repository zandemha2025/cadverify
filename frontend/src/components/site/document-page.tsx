import Link from "next/link";
import Image from "next/image";
import { OrderUpdate, ProductDemo, type Demo } from "./product-demo";
import { PartSpin } from "./product-intro";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { SiteCta, SiteShell } from "./site-shell";
import { PILOT_HREF, PILOT_WORKFLOWS } from "@/lib/site/navigation";

export type DocumentSection = {
  id: string;
  title: string;
  body: string;
  bullets?: string[];
  href?: string;
  link?: string;
  code?: string;
  action?: React.ReactNode;
};

type DocumentPageProps = {
  title: string;
  intro: string;
  sections: DocumentSection[];
  children?: React.ReactNode;
  label: string;
  cta?: boolean;
  preview?: Demo | "workspace" | "spin";
  primary?: React.ReactNode;
};

function Preview({ view }: { view: NonNullable<DocumentPageProps["preview"]> }) {
  if (view === "spin") return <PartSpin priority />;
  if (view === "workspace") {
    return (
      <figure className="cv-workspace-preview">
        <a href="/tour/process.webp" target="_blank" rel="noopener noreferrer">
          <Image width={1728} height={1080} unoptimized loading="eager" src="/tour/process.webp"
            alt="The Process view of a bearing housing. Eight methods pass the initial check. Compare estimates for a 100-part run." />
          <span>Enlarge the workspace view <ArrowUpRight size={18} aria-hidden="true" /></span>
        </a>
      </figure>
    );
  }
  return <><ProductDemo view={view} />{(view === "decision" || view === "quantity") && <OrderUpdate />}</>;
}

export function DocumentPage({ title, intro, sections, children, label, cta = true, preview, primary }: DocumentPageProps) {
  const pilotHref = PILOT_WORKFLOWS.includes(label)
    ? `${PILOT_HREF}?workflow=${encodeURIComponent(label)}#pilot`
    : PILOT_HREF;

  return (
    <SiteShell>
      <article className="cv-document cv-wrap">
        <p className="cv-breadcrumb"><Link href="/">ScaleCAD</Link> / {label}</p>
        <header className={preview ? "cv-document-hero cv-with-preview" : "cv-document-hero"}>
          <div className="cv-document-intro">
            <h1>{title}</h1>
            <p>{intro}</p>
            {primary}
            {cta && (
              <div className="cv-actions">
                <SiteCta />
                <Link href={pilotHref} className="cv-text-link">
                  Plan a team pilot <ArrowRight size={17} aria-hidden="true" />
                </Link>
              </div>
            )}
          </div>
          {preview && <Preview view={preview} />}
        </header>
        <div className="cv-document-body">
          <nav className="cv-contents" aria-label="On this page">
            {sections.map(section => <a key={section.id} href={`#${section.id}`}>{section.title}</a>)}
            {children && <a href="#pilot">Plan a pilot</a>}
          </nav>
          <div className="cv-document-sections">
            {sections.map(section => (
              <section id={section.id} key={section.id}>
                <h2>{section.title}</h2>
                <p>{section.body}</p>
                {section.bullets && <ul>{section.bullets.map(bullet => <li key={bullet}>{bullet}</li>)}</ul>}
                {section.code && <pre><code>{section.code}</code></pre>}
                {section.action ?? (section.href && (
                  <a href={section.href} className="cv-text-link">
                    {section.link} <ArrowUpRight size={17} aria-hidden="true" />
                  </a>
                ))}
              </section>
            ))}
            {children}
          </div>
        </div>
      </article>
    </SiteShell>
  );
}
