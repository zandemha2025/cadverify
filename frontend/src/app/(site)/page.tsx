import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Clock3, ScanLine, Workflow } from "lucide-react";
import { HeroUpload } from "@/components/site/hero-upload";
import { SiteShell } from "@/components/site/site-shell";
import styles from "./home.module.css";

export const metadata: Metadata = {
  title: "ScaleCAD — Check your part before you make it",
  description: "Upload a 3D model to spot design problems, compare manufacturing methods and see how much your part might cost to make.",
  alternates: { canonical: "/" },
};

const results = [
  {
    icon: ScanLine,
    title: "What needs fixing?",
    detail: "Find features that can cause trouble, like walls that are too thin or holes a tool can’t reach.",
  },
  {
    icon: Workflow,
    title: "How can I make it?",
    detail: "Compare manufacturing methods. Add your machines to check whether the part fits your equipment.",
  },
  {
    icon: Clock3,
    title: "What might it cost?",
    detail: "See estimated time and cost for your quantity, including the assumptions behind each number.",
  },
];

export default function HomePage() {
  return (
    <SiteShell>
      <div className={styles.home}>
        <section className={styles.start} aria-labelledby="check-title">
          <div className={styles.intro}>
            <h1 id="check-title">Check your part before you make it<span>.</span></h1>
            <p>Upload a 3D model to spot design problems, compare ways to make it and see what each might cost.</p>
          </div>
          <HeroUpload />
        </section>
        <section aria-label="What you’ll learn" className={styles.outcomes}>
          {results.map(({ icon: Icon, title, detail }) => (
            <div key={title}>
              <Icon size={26} strokeWidth={1.65} aria-hidden="true" />
              <h2>{title}</h2>
              <p>{detail}</p>
            </div>
          ))}
        </section>
        <section className={styles.questions} aria-labelledby="questions">
          <h2 id="questions">Before you start</h2>
          <div>
            <details>
              <summary>Which file do I need?</summary>
              <p>Export one part from your design software as STEP, STL or IGES. Choose the file here, or sign in first for files over 100 MB.</p>
            </details>
            <details>
              <summary>What happens to my file?</summary>
              <p>You sign in before ScaleCAD receives your part. The check runs on the server and saves the part and its results in your workspace. Only use files you have permission to share there.</p>
              <Link href="/security">How we handle your files <ArrowUpRight size={16} aria-hidden="true" /></Link>
            </details>
            <details>
              <summary>Is the estimate a quote?</summary>
              <p>No. It’s a calculation based on your model, quantity and rates. You can review the assumptions and replace them with your own numbers before asking a supplier for a quote.</p>
              <Link href="/method">How the check works <ArrowUpRight size={16} aria-hidden="true" /></Link>
            </details>
          </div>
        </section>
      </div>
    </SiteShell>
  );
}
