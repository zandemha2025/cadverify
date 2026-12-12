import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { factSection, servicesSection } from "@/components/site/fact-sections";
import { ACCESS, DELETING, REVIEW, SECTIONS, SHARE_LINKS, TRANSIT, USE, WHERE, WHO, hostingSection } from "@/components/v4/trust/facts";
import { getDeploymentFacts } from "@/lib/deployment-facts";

export const metadata: Metadata = {"title": "Security — ScaleCAD", "description": "Where your CAD files are kept, who can see them, how sign-in works, which services can receive data, and what this deployment states about hosting.", "alternates": {"canonical": "/security"}};
export const revalidate = 300;

export default async function Page() {
  const hosting = hostingSection(await getDeploymentFacts());
  return <DocumentPage label="Security" title="Where your CAD files go, and who can see them." intro="Review access, hosting and retention before you upload. These details describe the software and this deployment. Your organization decides which files it can approve." sections={[
    factSection(REVIEW, { href: "/sample", link: "Explore the sample without uploading" }),
    { id: "in-short", title: "In short", body: "The answers a security review asks first.", bullets: SECTIONS.filter((s) => s.id !== REVIEW.id && s.short).map((s) => s.short as string) },
    factSection(WHERE),
    factSection(WHO),
    factSection(SHARE_LINKS),
    factSection(USE),
    factSection(ACCESS),
    factSection({ ...hosting, title: "Connections and hosting", rows: [...TRANSIT.rows, ...hosting.rows] }),
    factSection(DELETING, { href: "/privacy#retention", link: "Privacy requests" }),
    servicesSection(),
    { id: "contact", title: "Security contact", body: "For security questionnaires, architecture notes, single sign-on and directory sync (SCIM) setup, or a security concern, email nazeem@scalecad.ai. Nothing on this page is a certification.", href: "mailto:nazeem@scalecad.ai", link: "Email the security contact" },
  ]} />;
}
