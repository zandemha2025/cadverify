import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { PilotForm } from "./pilot-form";

const intro = "ScaleCAD helps teams check whether they can make a part on their equipment and explain what the work might cost.";

export const metadata: Metadata = {
  title: "Company & contact — ScaleCAD",
  description: intro,
  alternates: { canonical: "/company" },
};

export default async function Page({ searchParams }: { searchParams: Promise<{ workflow?: string }> }) {
  const { workflow } = await searchParams;
  return (
    <DocumentPage
      label="Company & contact"
      title="Make the decision easier to explain."
      intro={intro}
      sections={[
        {
          id: "approach",
          title: "What can we make here?",
          body: "A designer needs to know whether a tool can reach a feature. A shop owner needs to know which machine could do the job. ScaleCAD helps both people review the same part, see what the estimate assumes and identify what to check next.",
        },
        {
          id: "evaluation",
          title: "Try ScaleCAD on work you know.",
          body: "A pilot compares estimates with work you’ve already done. Before you start, agree on the question and what would count as a useful result.",
          bullets: [
            "Choose parts that represent your usual work.",
            "List the machines, materials and rates you use.",
            "Set some completed jobs aside to test the estimates. Review where they matched and where they missed.",
            "Write down what still needs checking.",
          ],
          href: "/pilot",
          link: "See how a pilot works",
        },
        {
          id: "human",
          title: "Nazeem Ahmed · Founder",
          body: "I’m Nazeem Ahmed, the founder of ScaleCAD. Tell me what you make, what you need to decide and which records you have. We can talk through whether a pilot fits your plant. Reach me at nazeem@scalecad.ai.",
          href: "mailto:nazeem@scalecad.ai",
          link: "Email Nazeem",
        },
      ]}
    >
      <section id="pilot">
        <h2>Start with your question.</h2>
        <PilotForm initialWorkflow={workflow} />
      </section>
    </DocumentPage>
  );
}
