import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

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
          body: "Review material, machine time, labor and setup separately. Check which rates came from your shop and where ScaleCAD used a default.",
        },
        {
          id: "uncertainty",
          title: "Read the range around an estimate.",
          body: "A cost range shows how the result could vary under the assumptions used. To find out how close an estimate is, compare it with the recorded time and cost of a completed job.",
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
