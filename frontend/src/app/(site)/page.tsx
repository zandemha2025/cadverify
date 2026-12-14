import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { EntryNote, PartSpin, WatchDemo } from "@/components/site/product-intro";
import { ProductStories } from "@/components/site/product-stories";
import { SiteCta, SiteShell } from "@/components/site/site-shell";
import { FREE_CHECK_DETAILS, FREE_PERIOD } from "@/components/v4/check-allowance";
import { WORK_EMAIL_ACCESS, WORKSPACE_ACCESS } from "@/components/v4/trust/facts";
import styles from "./home.module.css";

export const metadata: Metadata = {
  title: "ScaleCAD — See what it takes to make your part",
  description: "ScaleCAD checks your 3D design for manufacturing problems, compares production methods and estimates cost at different order sizes.",
  alternates: { canonical: "/" },
};

const questions = [
  {
    title: "Which file do I need?",
    detail: "Export one part from your design software as STEP, STL or IGES. After you sign in, you can upload it in your workspace. If you don’t have a file yet, you can draw a simple part in Design Studio.",
    href: "/platform",
    link: "Explore the platform",
  },
  {
    title: "How large can my file be?",
    detail: "You can upload up to 2 GB. Some file types have a lower limit for processing. For a single STEP, STL or IGES file, your browser checks the size before sending it. ZIP and GZ files need to be uploaded and unpacked first.",
  },
  {
    title: "What happens the first time I sign in?",
    detail: "You’ll open your workspace. If your account requires phone verification, you’ll be asked for a code before your first check. You can add machines, shop rates and team members later.",
  },
  {
    title: "What counts as a free check?",
    detail: `${FREE_PERIOD} ${FREE_CHECK_DETAILS}`,
  },
  {
    title: "Can I start without shop rates or a supplier quote?",
    detail: "Start with the part. ScaleCAD uses typical rates where your own are missing. Review the assumptions behind an estimate, then replace them as you learn more.",
    href: "/method",
    link: "How the estimate works",
  },
  {
    title: "Can I use an estimate as a quote?",
    detail: "A supplier still needs to confirm the price and delivery date. Use the estimate to choose what to ask about, then compare the reply with the original calculation.",
    href: "/teams/sourcing",
    link: "How sourcing teams use it",
  },
  {
    title: "Can we review a whole parts list?",
    detail: "Yes. Catalog checks are available with an eligible work account or a pilot. Start with one part or talk to us about a larger review.",
    href: "/pilot",
    link: "Plan a pilot",
  },
];

export default function HomePage() {
  return (
    <SiteShell>
      <div className={styles.home}>
        <section className={styles.start} aria-labelledby="site-title">
          <div className={styles.intro}>
            <h1 id="site-title">See what it takes to make your part<span>.</span></h1>
            <p>ScaleCAD checks your 3D design for problems and estimates cost per part at different order sizes. Add your machines to check fit.</p>
            <div className={styles.actions}>
              <SiteCta className={"cv-button " + styles.primary} />
              <WatchDemo />
            </div>
            <EntryNote />
          </div>
          <PartSpin priority />
        </section>
        <ProductStories />
      </div>
      <section className={styles.trust} aria-labelledby="before">
        <div className={styles.home}>
          <div>
            <ShieldCheck size={34} aria-hidden="true" />
            <h2 id="before">Before you share a design.</h2>
            <p>You can open your workspace without uploading a file. Check which workspace is open. Only upload designs you can share with its members and ScaleCAD.</p>
            <Link href="/security">File handling and security <ArrowUpRight size={18} aria-hidden="true" /></Link>
          </div>
          <dl>
            <div>
              <dt>Who can see it?</dt>
              <dd>{WORK_EMAIL_ACCESS} {WORKSPACE_ACCESS} Anyone with a public link can open what it shares. Server operators can access storage.</dd>
            </div>
            <div>
              <dt>What does ScaleCAD keep?</dt>
              <dd>The service processes files on its servers and saves parts and results in your workspace. Your CAD files aren’t used to train models.</dd>
            </div>
            <div>
              <dt>Can I delete a part?</dt>
              <dd>Holds and retention rules can block deletion. Admins can delete eligible parts. Members can delete a part only if no one else checked or priced it. Viewers can’t delete parts. File cleanup can take longer. Backups, audit records and downloaded copies have separate limits.</dd>
            </div>
          </dl>
        </div>
      </section>
      <div className={styles.home}>
        <section className={styles.questions} aria-labelledby="questions">
          <h2 id="questions">Getting started</h2>
          <div>
            {questions.map(({ title, detail, href, link }) => (
              <details key={title}>
                <summary>{title}</summary>
                <p>{detail}</p>
                {href && <Link href={href}>{link} <ArrowUpRight size={16} aria-hidden="true" /></Link>}
              </details>
            ))}
          </div>
        </section>
        <section className={styles.close} aria-labelledby="next">
          <h2 id="next">Start with a part you know.</h2>
          <div className={styles.actions}>
            <SiteCta />
            <Link href="/pilot" className={styles.pilot}>Plan a team pilot <ArrowUpRight size={18} aria-hidden="true" /></Link>
          </div>
        </section>
      </div>
    </SiteShell>
  );
}
