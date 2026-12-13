import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "This outline shows what to include in a pilot report. It contains no customer results.";

export const metadata: Metadata = {
  title: "Pilot report — ScaleCAD",
  description: intro,
  alternates: { canonical: "/pilot-report" },
};

export default function Page() {
  return (
    <DocumentPage
      label="Pilot report"
      title="Leave the pilot with evidence your team can use."
      intro={intro}
      sections={[
        {
          id: "accuracy",
          title: "How close were the estimates?",
          body: "List the parts you set aside before fitting the cost model. Report errors for each method, including the biggest misses. When there are too few results, label the range as assumed and the accuracy as unknown.",
          href: "/method#evidence",
          link: "Which costs count as evidence?",
        },
        {
          id: "floor",
          title: "Which equipment and rates did you use?",
          body: "List the machines, materials and rates you provided. Mark any values that came from defaults so a reader can see where the estimate depends on assumptions.",
        },
        {
          id: "decisions",
          title: "What did the team decide?",
          body: "For each part, record whether to make it, buy it, consider new equipment or change the design. Include the reasons and the name of the person who reviewed the decision.",
        },
        {
          id: "next",
          title: "What still needs checking?",
          body: "List any missing equipment, open supplier questions and further tests. Agree on what information could change the decision.",
          href: "/pilot#pilot",
          link: "Plan an evaluation",
        },
      ]}
    />
  );
}
