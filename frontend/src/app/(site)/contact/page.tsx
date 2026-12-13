import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

const intro = "Contact ScaleCAD about pilots, product questions, support or security. Start with a description of the issue and leave sensitive files out of your message.";

export const metadata: Metadata = {
  title: "Contact — ScaleCAD",
  description: intro,
  alternates: { canonical: "/contact" },
};

export default function Page() {
  return (
    <DocumentPage
      label="Contact"
      title="Talk through the decision."
      intro={intro}
      cta={false}
      sections={[
        {
          id: "general",
          title: "Product questions and support",
          body: "For help with a part check, account access or setting up ScaleCAD, email nazeem@scalecad.ai.",
          href: "mailto:nazeem@scalecad.ai",
          link: "Email ScaleCAD",
        },
        {
          id: "pilots",
          title: "Pilot evaluations",
          body: "Tell us what you make and what you’d like to test. Use the pilot form or email nazeem@scalecad.ai. Agree on how to handle your CAD files before sharing them.",
          href: "/pilot",
          link: "Plan a pilot",
        },
        {
          id: "security",
          title: "Security and privacy",
          body: "Email nazeem@scalecad.ai to report a security concern, request a privacy review or ask who can access your files.",
          href: "mailto:nazeem@scalecad.ai",
          link: "Email the security contact",
        },
      ]}
    />
  );
}
