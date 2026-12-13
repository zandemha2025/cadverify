import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { SiteCta } from "@/components/site/site-shell";
import { PilotForm } from "../company/pilot-form";

export const metadata: Metadata = {
  title: "Pilot — ScaleCAD",
  description: "Start with up to 25 parts. Compare ScaleCAD’s estimates with work your plant has already done before deciding on a larger pilot.",
  alternates: { canonical: "/pilot" },
};

export default async function PilotPage({ searchParams }: { searchParams: Promise<{ workflow?: string }> }) {
  const { workflow } = await searchParams;
  return (
    <DocumentPage
      label="Pilot"
      title="Find out which work belongs on your floor."
      intro="Choose up to 25 parts that represent your usual work. We’ll review them with you to see whether a larger pilot would answer your question."
      cta={false}
      sections={[
        {
          id: "self-serve",
          title: "Check parts on your own.",
          body: "You can also start in ScaleCAD. Upload files, a folder or a ZIP and add the machines you use. Review which parts might fit your equipment and which need another process or supplier.",
          action: <SiteCta />,
        },
        {
          id: "inputs",
          title: "Choose parts for the review.",
          body: "Agree on data handling before sharing CAD. After approval, choose up to 25 representative STL, STEP or IGES parts. If a supplier price is missing, leave it unknown and compare machine hours and material first.",
          href: "/security#review",
          link: "Review restricted files before upload",
          bullets: [
            "Materials and the allowed variation in each critical dimension.",
            "Your equipment list, machine rates and labor rates.",
            "Quantities, supplier quotes or purchase costs, and recorded time and costs for completed work.",
          ],
        },
        {
          id: "scope",
          title: "Agree on the pilot.",
          body: "If you decide to continue, a paid pilot typically covers one plant and up to 500 supported part numbers over 4–6 weeks. Once we review the available data, we’ll agree on the manufacturing processes, schedule and how to judge the results in the order form.",
        },
        {
          id: "outcome",
          title: "Compare estimates with completed work.",
          body: "Review what you could make in-house, where you lack equipment and how the estimates compare with your purchase costs. Check the estimates against jobs set aside for testing. Your engineers still need to confirm any proposed machine change before you buy equipment or move work.",
          href: "/pilot-report",
          link: "See what the pilot report covers",
        },
      ]}
    >
      <section id="pilot">
        <h2>Request a review of up to 25 parts.</h2>
        <PilotForm initialWorkflow={workflow} />
      </section>
    </DocumentPage>
  );
}
