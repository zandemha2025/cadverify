import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { PilotForm } from "../company/pilot-form";
import { getPlans } from "@/lib/plans";
import { SIGNUP_HREF } from "@/lib/site/navigation";

export const metadata: Metadata = {
  title: "Pilot — ScaleCAD",
  description: "Qualify with 25 representative parts, then scope a $7,500, 4–6 week evaluation of up to 500 parts against your plant’s equipment and actuals.",
  alternates: { canonical: "/pilot" },
};

export default async function PilotPage({ searchParams }: { searchParams: Promise<{ workflow?: string }> }) {
  const [{ workflow }, plans] = await Promise.all([searchParams, getPlans()]);
  const catalog = plans.free.catalog_parts;
  return <DocumentPage label="Pilot" title="Find out which work belongs on your floor." intro="Start with a free discussion of up to 25 representative parts. Use synthetic examples while data handling is under review." sections={[
    {
      id: "self-serve",
      title: `Or run ${catalog} parts yourself, free.`,
      body: `With a work email, check up to ${catalog} parts at once (files, a folder or a ZIP, with an optional parts list of quantities and materials). Each one is sorted against the machines you declare: make in-house, buy outside, needs a new machine, or can't be made as drawn, with machine hours and material first. No call needed.`,
      href: SIGNUP_HREF,
      link: `Run ${catalog} parts free`,
    },
    {
      id: "inputs",
      title: "Start with representative inputs.",
      body: "Agree on data handling before sharing CAD. After approval, choose up to 25 representative STL, STEP or IGES parts and describe the equipment, material, tolerances and volumes. If buy prices are missing, leave them unknown and compare machine hours and material first.",
      href: "/security#review",
      link: "Review restricted files before upload",
    },
    {
      id: "scope",
      title: "Agree on the paid evaluation.",
      body: "$7,500 covers 4–6 weeks, one plant, agreed process families and up to 500 supported part numbers. The fee is credited toward your first-year annual agreement if you continue. Schedule and success criteria are agreed in the order form after input readiness is checked.",
      href: "/pricing",
      link: "Review pricing and scope",
    },
    {
      id: "outcome",
      title: "Review a decision brief, including the misses.",
      body: "Review capability gaps and estimates. Compare documented buy prices where available. Measure error only with enough real jobs held out for each method. Confirm the turnaround after intake and ask an engineer to review any proposed equipment change.",
      href: "/method#evidence",
      link: "Check which costs qualify",
    },
  ]} cta={false}><section id="pilot"><h2>Request a 25-part qualification.</h2><PilotForm initialWorkflow={workflow} /></section></DocumentPage>;
}
