import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { factSection, servicesSection } from "@/components/site/fact-sections";
import { ACCESS, DELETING, REVIEW, SECTIONS, SHARE_LINKS, TRANSIT, USE, WHERE, WHO, hostingSection } from "@/components/v4/trust/facts";
import { getDeploymentFacts } from "@/lib/deployment-facts";

export const metadata: Metadata = {"title": "Security — ScaleCAD", "description": "Where ScaleCAD stores your CAD files, who can see them and what happens when you share or delete a part.", "alternates": {"canonical": "/security"}};
export const revalidate = 300;

export default async function Page() {
  const hosting = factSection(hostingSection(await getDeploymentFacts()));
  const transit = factSection(TRANSIT);
  return <DocumentPage label="Security" title="Who can see your CAD files?" intro="ScaleCAD processes your design on its servers. Everyone in your organization can see standard saved parts and cost records. Controlled parts may need extra permission. Only upload files you have permission to share." sections={[
    factSection(REVIEW),
    { id: "in-short", title: "In short", body: "What happens when you check a part.", bullets: SECTIONS.filter((s) => s.id !== REVIEW.id && s.short).map((s) => s.short as string) },
    factSection(WHERE),
    factSection(WHO),
    factSection(SHARE_LINKS),
    factSection(USE),
    factSection(ACCESS),
    { ...transit, id: "hosting", title: "Connections and hosting", body: "Hosting details come from this deployment’s settings.", bullets: [...(transit.bullets ?? []), ...(hosting.bullets ?? [])] },
    factSection(DELETING, { href: "/privacy#retention", link: "Privacy requests" }),
    servicesSection(),
    { id: "contact", title: "Security contact", body: "For security questionnaires, architecture notes, single sign-on and directory sync (SCIM) setup, or a security concern, email nazeem@scalecad.ai. Nothing on this page is a certification.", href: "mailto:nazeem@scalecad.ai", link: "Email the security contact" },
  ]} />;
}
