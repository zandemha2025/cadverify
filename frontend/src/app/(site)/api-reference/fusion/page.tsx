import type { Metadata } from "next";
import { DocumentPage } from "@/components/site/document-page";

export const metadata: Metadata = {
  title: "Fusion revision checks · Local experiment — ScaleCAD",
  robots: { index: false },
  description:
    "Review a synthetic STEP export, confirm its destination and verify the saved revision in a disposable test site.",
  alternates: { canonical: "/api-reference/fusion" },
};

export default function FusionGuide() {
  return (
    <DocumentPage
      label="Local experiment"
      title="Check a saved Fusion revision"
      intro="There is no public installer for this revision check. Package signing and native installation still need independent testing. Use a synthetic part and a disposable local site."
      cta={false}
      sections={[
        {
          id: "prepare",
          title: "Prepare the test site",
          body: "The lab administrator must authorize the exact host version, local API and web address, organization and expiry. The API declines exports by default.",
          bullets: [
            "Bind both services to 127.0.0.1 on the approved ports. Use a temporary read-write key for the test account.",
            "Start the test add-in manually. Open the latest saved design with no unsaved edits. Keep the test part under 5 MiB.",
            "Record the operating system and Fusion build. Never put a key in a settings file or screenshot.",
          ],
        },
        {
          id: "preview",
          title: "Inspect the export",
          body: "Choose Preview ScaleCAD test export. Compare the document ID, revision, file digest, millimetre units and destinations with the approved test. Cancel discards the pending export.",
          bullets: [
            "Choose a material class and enter increasing lot sizes. Check the preview again.",
            "Only use Send STEP and check for the expected destinations. The test site retains the STEP file, analysis and saved cost decision.",
            "If pricing fails, an analysis may remain. A completed handoff requires both saved records.",
          ],
        },
        {
          id: "receipt",
          title: "Verify the receipt",
          body: "Choose Open saved record and sign in as the test user. Match the document, revision and quantities. An identical repeat returns the same receipt. Changed bytes or inputs on the same revision cause a revision conflict.",
          bullets: [
            "A newer version closes the earlier handoff. Confirm that the older version and a revoked key are both refused.",
            "The receipt creates no demand, purchase or approval. Remove the add-in, revoke the temporary key and retire the test site.",
          ],
          href: "/api-reference#fusion",
          link: "Return to the API guide",
        },
      ]}
    />
  );
}
