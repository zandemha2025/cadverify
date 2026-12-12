import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { factSection, servicesSection } from "@/components/site/fact-sections";
import { DELETING, REVIEW, USE, hostingSection } from "@/components/v4/trust/facts";
import { getDeploymentFacts } from "@/lib/deployment-facts";

export const metadata: Metadata = {"title": "Data processing — ScaleCAD", "description": "Which services can receive data, the purpose of processing, deletion and return, and what this deployment states about hosting.", "alternates": {"canonical": "/dpa"}};
export const revalidate = 300;

export default async function Page() {
  const hosting = hostingSection(await getDeploymentFacts());
  return <DocumentPage label="Data processing" title="How we process your data." intro="Use this summary to start your review. Confirm the active providers, data locations and written processing terms for your deployment before sharing files." sections={[
    factSection(REVIEW, { id: "approval", href: "/security#review", link: "Review access and sharing" }),
    servicesSection({ id: "subprocessors", title: "Potential subprocessors and recipients" }),
    factSection(hosting),
    factSection(USE, { title: "Purpose of processing" }),
    factSection(DELETING, { title: "Deletion and return", href: "/privacy#retention", link: "Privacy requests" }),
    { id: "review", title: "Security review", body: "Contact nazeem@scalecad.ai to discuss security questionnaires, architecture and a data processing addendum.", href: "mailto:nazeem@scalecad.ai", link: "Start a security review" },
  ]} cta={false} />;
}
