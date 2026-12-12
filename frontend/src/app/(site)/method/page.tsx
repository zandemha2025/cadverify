import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";
import { MIN_HELD_OUT, MIN_REAL_RECORDS } from "@/components/v4/calibration-limits";

export const metadata: Metadata = {"title": "How it works — ScaleCAD", "description": "Move from a CAD file to a manufacturing decision with the inputs, assumptions and open questions still attached.", "alternates": {"canonical": "/method"}};

export default function Page() {
  return <DocumentPage label="How it works" title="Know how the answer was reached." intro="Move from a CAD file to a manufacturing decision with the inputs, assumptions and open questions still attached." sections={[
  {
    "id": "part",
    "title": "Start with the part and its requirements.",
    "body": "Try the sample or a synthetic part first. Describe the material, operating conditions and available equipment. Get approval for the deployment and the data before uploading restricted CAD.",
    "href": "/sample",
    "link": "Inspect the sample geometry"
  },
  {
    "id": "route",
    "title": "Find a process worth investigating.",
    "body": "The engine uses geometry to suggest manufacturing routes and checks manufacturability for each process. An engineer still needs to approve the route and operating conditions.",
    "bullets": [
      "Check access, draft and other process-specific findings.",
      "Review your available machine envelope and materials.",
      "Investigate alternatives when the preferred route has blockers."
    ]
  },
  {
    "id": "sources",
    "title": "Open the inputs behind the estimate.",
    "body": "Check the sources for material, machine time, labor and setup. Replace assumptions with your own rates where available. Leave missing supplier prices unknown. An unpriced route has no cost comparison or savings to claim.",
    "href": "/sample?view=resources",
    "link": "Inspect the sample estimate"
  },
  {
    "id": "uncertainty",
    "title": "Keep uncertainty visible.",
    "body": "The recorded sample estimates $14.14 per part for MJF at quantity 10. The $8.49–$19.80 range comes from assumptions. With zero measured outcomes, its accuracy is unknown."
  },
  {
    "id": "evidence",
    "title": "Which costs count as evidence?",
    "body": "You can explore the workflow without supplier data. Keep test rows marked as synthetic. A supplier quote can inform a purchase comparison. It cannot measure your shop’s production cost.",
    "bullets": [
      "Match your own jobs to the same part, method and quantity. Review quoted prices and invoices separately from in-house costs.",
      "For cost calibration, use actual or pilot unit costs in USD with known materials, supported processes and usable estimates. Hours alone can inform a time comparison.",
      "Supplier quotes, invoices, anonymous replies, test data, unconverted currencies and unverified weldment costs do not count toward cost calibration.",
      `Cost calibration needs at least ${MIN_REAL_RECORDS} eligible jobs with usable estimates. A measured range needs at least ${MIN_HELD_OUT} held-out results for that method. Parts set aside for this check stay out of the fit. Meeting the minimum does not guarantee accuracy.`
    ],
    "href": "/pilot-report#accuracy",
    "link": "Review the pilot evidence"
  },
  {
    "id": "repair",
    "title": "Repair a part that isn’t a closed solid.",
    "body": "When a file has open edges, some routes cannot be priced. ScaleCAD can try closing gaps on a copy and checking the result. Review the geometry before using a repaired file.",
    "bullets": [
      "If the copy is a closed solid, compare the before and after volumes. Download it or open it as a new part linked to the original.",
      "Inspect critical features even when the volume barely changes. A repair can fill a bore or pocket that belongs in the design.",
      "If the shape changed or repair failed, heal the faces in your CAD tool and export a solid body. A surface with no thickness may need redesign."
    ]
  },
  {
    "id": "review",
    "title": "Keep a person in the decision.",
    "body": "Your team reviews machine setup, operating conditions, material suitability and the final design. Save the evidence with the decision, then bring real hours and costs back into the next analysis."
  }
]} />;
}
