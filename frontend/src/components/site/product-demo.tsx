"use client";

import Image from "next/image";
import { useState } from "react";
import { ArrowRight, Check, Info } from "lucide-react";
import { track } from "@/lib/analytics";
import { costContext, processQuote, quantityViews, usd } from "@/lib/site/product-demo";
import styles from "./product-demo.module.css";

export type Demo = "design" | "machine" | "quantity" | "decision";

function DesignCheck() {
  const [highlight, setHighlight] = useState(true);
  return (
    <figure className={styles.visual}>
      <div className={styles.toolbar}>
        <div role="group" aria-label="Design view" className={styles.choices}>
          <button type="button" aria-pressed={!highlight} onClick={() => setHighlight(false)}>Part</button>
          <button type="button" aria-pressed={highlight} onClick={() => setHighlight(true)}>Show issue</button>
        </div>
      </div>
      <Image className={styles.finding} src={highlight ? "/tour/finding.webp" : "/tour/part.webp"}
        width={900} height={590} unoptimized alt={highlight ? "The purple side walls have no taper. The marked face needs two degrees for injection molding." : "The housing as designed, with six mounting pads around its rim."} />
      <figcaption aria-live="polite" className={styles.reading}>
        {highlight ? <><strong>The sides could stick in the mold</strong> The purple walls are straight. Taper the marked wall by 2° to help it slide out.</> :
          <><strong>Bearing housing</strong> The file shows a single, closed part.</>}
      </figcaption>
    </figure>
  );
}

function MachineFit() {
  return (
    <figure className={styles.visual}>
      <Image className={styles.machine} src="/tour/machine.webp" width={1100} height={752} unoptimized
        alt="ScaleCAD draws the housing to scale inside the declared build area and enlarges the view of the part." />
      <figcaption className={styles.reading}>
        <strong><Check aria-hidden="true" size={16} /> Fits the workshop printer</strong>
        Estimated time for 100 parts · 113 machine hours
      </figcaption>
    </figure>
  );
}

function AtVolume() {
  const [chosen, setChosen] = useState(quantityViews[0]);
  const quantity = chosen.units.toLocaleString("en-US");
  return (
    <figure className={styles.visual}>
      <div className={styles.toolbar}>
        <span>Order size</span>
        <div role="group" aria-label="Order size" className={styles.choices}>
          {quantityViews.map(view => (
            <button type="button" aria-pressed={view === chosen} key={view.units} onClick={() => {
              if (chosen !== view) track("site_order_size_changed");
              setChosen(view);
            }}>
              {view.units.toLocaleString("en-US")}
            </button>
          ))}
        </div>
      </div>
      <Image unoptimized className={styles.chart} width={1200} height={560} src={"/tour/cost-" + chosen.units + ".webp"}
        alt={"Filament printing costs an estimated " + usd(chosen.unitCents) + " each at " + quantity + " parts. Dashed lines require a design change."} />
      <figcaption className={styles.reading} aria-live="polite" aria-atomic="true">
        <strong>{usd(chosen.unitCents)} each · Filament printing</strong>
        {costContext(chosen)}
      </figcaption>
    </figure>
  );
}

function Compare() {
  return (
    <figure className={styles.visual}>
      <div className={styles.compare}>
        <p>Bearing housing <ArrowRight size={16} aria-hidden="true" /> 100 parts</p>
        <dl>
          <div>
            <dt>In-house</dt>
            <dd>{usd(processQuote.make)} <small>each</small></dd>
            <dd>Workshop printer</dd>
          </div>
          <div>
            <dt>Outside</dt>
            <dd>{usd(processQuote.buy)} <small>each</small></dd>
            <dd>Job shop estimate</dd>
          </div>
        </dl>
      </div>
      <figcaption className={styles.reading}>
        <strong><Info size={16} aria-hidden="true" /> Difference of {usd(processQuote.buy - processQuote.make)} per part</strong>
        Both estimates use typical rates. A supplier quote or a different machine rate can change the decision.
      </figcaption>
    </figure>
  );
}

export function ProductDemo({ view }: { view: Demo }) {
  if (view === "design") return <DesignCheck />;
  if (view === "machine") return <MachineFit />;
  if (view === "quantity") return <AtVolume />;
  return <Compare />;
}
