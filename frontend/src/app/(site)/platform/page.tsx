import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "Engineering, manufacturing and sourcing can review the same CAD file, compare ways to make the part and see what each estimate assumes.";

export const metadata: Metadata = {
  title: "Platform — ScaleCAD",
  description: intro,
  alternates: { canonical: "/platform" },
};

export default function Page() {
  return (
    <DocumentPage
      preview="workspace"
      label="Platform"
      title="Keep the part, the decision and the evidence together."
      intro={intro}
      sections={[
        {
          id: "verify",
          title: "Review one part.",
          body: "Upload a part to see which manufacturing processes might work. Look for features that could cause trouble, such as a deep pocket a cutting tool may struggle to reach.",
          href: "/method",
          link: "See how ScaleCAD checks a part",
        },
        {
          id: "floor",
          title: "Check the fit with your machines.",
          body: "Add your machines, the materials they can handle and your shop rates. If the part needs a larger machine or a different material, take that question to your team.",
          href: "/teams/in-house-manufacturing",
          link: "Explore in-house manufacturing",
        },
        {
          id: "catalog",
          title: "Review several parts together.",
          body: "An eligible work account or pilot lets you check a folder or ZIP. Review failed or incomplete checks to see which parts need attention.",
        },
        {
          id: "record",
          title: "Save the reasons for a decision.",
          body: "Keep the estimate with its assumptions and compare alternatives. Review the saved part with colleagues in your organization. Anyone with a public share link can open what it shows.",
        },
        {
          id: "fit",
          title: "Check how files are handled.",
          body: "Before you share sensitive designs, find out where files are stored, who can access them and how to delete them.",
          href: "/security",
          link: "Review file security",
        },
      ]}
    />
  );
}
