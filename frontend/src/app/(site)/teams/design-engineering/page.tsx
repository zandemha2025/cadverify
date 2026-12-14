import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "See which features could be hard to make, why they matter and what to check before you hand over the design.";

export const metadata: Metadata = {
  title: "Design engineering — ScaleCAD",
  description: intro,
  alternates: { canonical: "/teams/design-engineering" },
};

export default function Page() {
  return (
    <DocumentPage
      preview="design"
      label="Design engineering"
      title="Find the manufacturing issue before the next review."
      intro={intro}
      sections={[
        {
          id: "findings",
          title: "Locate the feature.",
          body: "A wall with too little slope can make it hard to remove a part from a mold. Compare the measured angle with the angle required for molding.",
        },
        {
          id: "process",
          title: "Check other ways to make it.",
          body: "If molding looks difficult, consider another process. For machining, check whether a cutting tool can reach the same surfaces.",
        },
        {
          id: "iterate",
          title: "Change the design, then rerun it.",
          body: "Update the part in your CAD tool and check the revised file. Compare the findings to see if the change addressed the original problem.",
        },
        {
          id: "signoff",
          title: "Keep engineering sign-off with your team.",
          body: "Your engineers still need to review how the part will be used, approve it for production and complete any required certification.",
        },
      ]}
    />
  );
}
