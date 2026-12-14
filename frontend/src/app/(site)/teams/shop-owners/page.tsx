import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "Check whether your equipment can handle a job and use your own rates to prepare a quote.";

export const metadata: Metadata = {
  title: "Shop owners — ScaleCAD",
  description: intro,
  alternates: { canonical: "/teams/shop-owners" },
};

export default function Page() {
  return (
    <DocumentPage
      preview="machine"
      label="Shop owners"
      title="See whether the incoming job fits your shop."
      intro={intro}
      sections={[
        {
          id: "fit",
          title: "Check the job before booking time.",
          body: "Review the proposed manufacturing process. Confirm that a machine in your shop can handle the part’s size, material and setup.",
        },
        {
          id: "rates",
          title: "Use your shop’s rates.",
          body: "Enter machine and labor rates. Check any defaults against your experience with similar parts.",
        },
        {
          id: "quote",
          title: "Prepare your quote.",
          body: "Review setup, machine time, material and labor. Use the estimate to decide what to charge, then confirm the terms and delivery date with your customer.",
        },
        {
          id: "learn",
          title: "Compare the estimate with the completed job.",
          body: "Check the hours and costs you recorded against the estimate. When they differ, look at which step took more time or used more material.",
        },
      ]}
    />
  );
}
