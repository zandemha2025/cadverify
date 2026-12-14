import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { MIN_HELD_OUT, MIN_REAL_RECORDS } from "@/components/v4/calibration-limits";

const intro = "See how ScaleCAD uses a part’s geometry, your requirements and your shop rates to suggest ways to make it and estimate the cost.";

export const metadata: Metadata = {
  title: "How it works — ScaleCAD",
  description: intro,
  alternates: { canonical: "/method" },
};

export default function Page() {
  return (
    <DocumentPage
      preview="quantity"
      label="How it works"
      title="Know how the answer was reached."
      intro={intro}
      sections={[
        {
          id: "part",
          title: "Start with the part and its requirements.",
          body: "Upload a part and review the material ScaleCAD reads or assumes. Change it if needed. Check what the part must withstand with the designer.",
        },
        {
          id: "route",
          title: "Check how the part could be made.",
          body: "ScaleCAD checks the shape against the requirements of different manufacturing processes. For each suggestion, review the features that could make production difficult.",
          bullets: [
            "Can a cutting tool reach the surfaces it needs to machine?",
            "Do the walls slope enough for the part to come out of a mold?",
            "Is the part small enough for your machine, and can it work with the material?",
          ],
        },
        {
          id: "sources",
          title: "See what goes into the estimate.",
          body: "Review material, machine time, labor and setup separately. Check which rates came from your shop and where ScaleCAD used a default. Leave missing supplier prices unknown. Without a price you have no cost comparison or savings to claim.",
        },
        {
          id: "uncertainty",
          title: "Read the range around an estimate.",
          body: "A cost range shows how the result could vary under the assumptions used. To find out how close an estimate is, compare it with the recorded time and cost of a completed job.",
        },
        {
          id: "evidence",
          title: "Which costs count as evidence?",
          body: "You can explore the workflow without supplier data. Keep test rows marked as synthetic. A supplier quote can inform a purchase comparison. It cannot measure your shop’s production cost.",
          bullets: [
            "Match your own jobs to the same part, method and quantity. Review quoted prices and invoices separately from in-house costs.",
            "For cost calibration, use actual or pilot unit costs in USD with known materials, supported processes and usable estimates. Hours alone can inform a time comparison.",
            "Supplier quotes, invoices, anonymous replies, test data, unconverted currencies and unverified weldment costs do not count toward cost calibration.",
            `Cost calibration needs at least ${MIN_REAL_RECORDS} eligible jobs with usable estimates. A measured range needs at least ${MIN_HELD_OUT} held-out results for that method. Parts set aside for this check stay out of the fit. Meeting the minimum does not guarantee accuracy.`
          ],
          href: "/pilot-report#accuracy",
          link: "Review the pilot evidence"
        },
        {
          id: "repair",
          title: "Repair a part that isn’t a closed solid.",
          body: "Gaps in a model can prevent a cost estimate. ScaleCAD can try to join touching faces and fill openings on a copy. The original file stays unchanged.",
          bullets: [
            "If the copy closes, compare it with the original before using it. A repair can fill an opening that belongs in the design, such as a bolt hole.",
            "ScaleCAD flags a volume change above 2% or a change it could not measure. Check the shape in your CAD tool even when the difference is small.",
            "If gaps remain in a STEP or IGES model, try joining the faces where available. You may need to rebuild a missing face or add thickness to a surface in your CAD tool. Export the solid body and check it again.",
          ],
        },
        {
          id: "review",
          title: "Review the result with your team.",
          body: "Your engineers confirm the machine setup, material and operating conditions before approving the design for production. Save the reasons for their decision with the part.",
        },
      ]}
    />
  );
}
