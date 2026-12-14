import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "Choose your team to see how ScaleCAD helps with design reviews, manufacturing, cost estimates and sourcing.";

export const metadata: Metadata = {
  title: "Workflows — ScaleCAD",
  description: intro,
  alternates: { canonical: "/teams" },
};

export default function Page() {
  return (
    <DocumentPage
      preview="spin"
      label="Workflows"
      title="Start with the work you need to move forward."
      intro={intro}
      sections={[
        {
          id: "in-house-manufacturing",
          title: "Know which work belongs on your floor.",
          body: "Check whether a part fits the machines you own and estimate the time and materials the job would take.",
          href: "/teams/in-house-manufacturing",
          link: "Explore in-house manufacturing",
        },
        {
          id: "design-engineering",
          title: "Find the manufacturing issue before the next review.",
          body: "See which features could be hard to make, why they matter and what to check before you hand over the design.",
          href: "/teams/design-engineering",
          link: "Explore design engineering",
        },
        {
          id: "cost-engineering",
          title: "Bring a defensible estimate to the review.",
          body: "Explain the cost of a part by showing how much comes from materials, machine time, labor and setup.",
          href: "/teams/cost-engineering",
          link: "Explore cost engineering",
        },
        {
          id: "sourcing",
          title: "Ask a better question about the quote.",
          body: "Compare the supplier’s quote with your estimate and see which differences in materials, quantities or setup are worth asking about.",
          href: "/teams/sourcing",
          link: "Explore sourcing",
        },
        {
          id: "shop-owners",
          title: "See whether the incoming job fits your shop.",
          body: "Check whether your equipment can handle a job and use your own rates to prepare a quote.",
          href: "/teams/shop-owners",
          link: "Explore tools for shop owners",
        },
      ]}
    />
  );
}
