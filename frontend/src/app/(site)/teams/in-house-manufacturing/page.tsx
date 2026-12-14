import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "Check whether a part fits the machines you own and estimate the time and materials the job would take.";

export const metadata: Metadata = {
  title: "In-house manufacturing — ScaleCAD",
  description: intro,
  alternates: { canonical: "/teams/in-house-manufacturing" },
};

export default function Page() {
  return (
    <DocumentPage
      preview="machine"
      label="In-house manufacturing"
      title="Know which work belongs on your floor."
      intro={intro}
      sections={[
        {
          id: "equipment",
          title: "Start with the equipment you own.",
          body: "List each machine, the work it can do, the largest part it can handle, the materials it supports and its hourly rate.",
        },
        {
          id: "fit",
          title: "Check the part against the machine.",
          body: "A part may suit a process like milling and still be too large for your mill. Check its dimensions, material and setup with the person who will run the job.",
        },
        {
          id: "resources",
          title: "Estimate the work.",
          body: "Review material, setup, machine time and labor at your shop’s rates. If you would need another machine, consider the purchase separately.",
        },
        {
          id: "review",
          title: "Flag what’s missing.",
          body: "Ask your team to confirm any uncertain inputs. Save the decision with the part and compare it with the time and materials used after the job.",
        },
      ]}
    />
  );
}
