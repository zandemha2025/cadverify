import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "Explain the cost of a part by showing how much comes from materials, machine time, labor and setup.";

export const metadata: Metadata = {
  title: "Cost engineering — ScaleCAD",
  description: intro,
  alternates: { canonical: "/teams/cost-engineering" },
};

export default function Page() {
  return (
    <DocumentPage
      preview="quantity"
      label="Cost engineering"
      title="Bring a defensible estimate to the review."
      intro={intro}
      sections={[
        {
          id: "drivers",
          title: "Review each cost.",
          body: "Look at the time, quantity and rate behind each amount. For example, a long setup can make a small order much more expensive per part.",
        },
        {
          id: "basis",
          title: "Check where the rates came from.",
          body: "Your shop may supply the machine rate while ScaleCAD estimates how long each part takes. Flag any default that needs a shop measurement.",
        },
        {
          id: "compare",
          title: "Compare the same job.",
          body: "Match the part, material, process and quantity before comparing options. Check which extra costs a supplier included in a quote.",
        },
        {
          id: "actuals",
          title: "Check the estimate against completed work.",
          body: "Compare the estimate with recorded hours, materials and costs. Use the differences to decide which assumptions need another look.",
        },
      ]}
    />
  );
}
