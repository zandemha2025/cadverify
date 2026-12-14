import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "Compare the supplier’s quote with your estimate and see which differences in materials, quantities or setup are worth asking about.";

export const metadata: Metadata = {
  title: "Sourcing — ScaleCAD",
  description: intro,
  alternates: { canonical: "/teams/sourcing" },
};

export default function Page() {
  return (
    <DocumentPage
      preview="decision"
      label="Sourcing"
      title="Ask a better question about the quote."
      intro={intro}
      sections={[
        {
          id: "drivers",
          title: "Ask what the quote includes.",
          body: "Check material, machine time, labor and setup separately. If setup stands out, ask how many parts share that cost.",
        },
        {
          id: "comparison",
          title: "Compare the same order.",
          body: "Match the part revision, quantity, material and manufacturing process. Ask whether the supplier included inspection, finishing and delivery.",
        },
        {
          id: "handoff",
          title: "Share the open questions.",
          body: "Give engineering and manufacturing the same part record. Flag unresolved design issues and any assumptions that the supplier still needs to confirm.",
        },
        {
          id: "qualification",
          title: "Confirm the supplier’s offer.",
          body: "A cost estimate can guide the discussion. Your team still qualifies the supplier, agrees on terms and confirms quality and delivery requirements.",
        },
      ]}
    />
  );
}
