import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { OrderUpdate, ProductDemo, type Demo } from "./product-demo";
import styles from "./product-demo.module.css";

const stories: { view: Demo; label: string; question: string; body: string; href: string; link: string }[] = [
  {
    view: "design",
    label: "Design review",
    question: "What needs fixing?",
    body: "A shape that prints cleanly can get stuck in a mold. See the problem on the part, which process it affects and what to change before you send out the design.",
    href: "/teams/design-engineering",
    link: "How to review a design",
  },
  {
    view: "machine",
    label: "Machine fit",
    question: "Can we make it here?",
    body: "Check the part against the machines and materials you have. Even when it fits, the hours it takes can make a job shop the better choice.",
    href: "/teams/in-house-manufacturing",
    link: "How to check machine fit",
  },
  {
    view: "quantity",
    label: "Cost estimating",
    question: "What changes at 10,000 parts?",
    body: "Pick an order size. We assume three parts per print bed, so setup costs the same per part. The savings depend on how much faster the team gets at finishing them.",
    href: "/teams/cost-engineering",
    link: "What goes into the estimate",
  },
  {
    view: "decision",
    label: "Sourcing",
    question: "Make it or buy it?",
    body: "Compare in-house and job shop estimates with any supplier quote. Keep the quote separate from what you pay today. Save your decision and reasons with the part.",
    href: "/teams/sourcing",
    link: "How to compare a quote",
  },
];

export function ProductStories() {
  return (
    <section id="how-it-works" aria-labelledby="explore" className={styles.stories}>
      <header className={styles.guide}>
        <h2 id="explore">One part, four decisions.</h2>
        <p>Follow a bearing housing through ScaleCAD. These results use one printer and typical rates. Your design and shop settings will change the answers.</p>
      </header>
      {stories.map(({ view, label, question, body, href, link }, index) => (
        <article className={styles.story} key={view} id={view}>
          <div className={styles.words}>
            <p className={styles.step}><span>0{index + 1}</span> {label}</p>
            <h3>{question}</h3>
            <p>{body}</p>
            <Link href={href}>{link} <ArrowUpRight size={17} aria-hidden="true" /></Link>
          </div>
          <ProductDemo view={view} />
        </article>
      ))}
      <OrderUpdate />
    </section>
  );
}
