"use client";

import Image from "next/image";
import { useId } from "react";
import { Check, Info } from "lucide-react";
import { track } from "@/lib/analytics";
import { WorkVolume } from "@/components/work-volume";
import { workVolume } from "@/lib/work-volume";
import { availableTime, workshop, costContext, printingCosts, quantityViews, usd, type QuantityView } from "@/lib/site/product-demo";
import { useDemoVisit } from "./demo-visit";
import styles from "./product-demo.module.css";

export type Demo = "design" | "machine" | "quantity" | "decision";

function DesignCheck() {
  const [highlight, setHighlight] = useDemoVisit().highlight;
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
  const [hours, setHours] = useDemoVisit().hours;
  const space = workVolume(workshop.printer, workshop.housing);
  return (
    <figure className={styles.visual}>
      <div className={styles.machine}>
        <svg viewBox="0 75 860 695" aria-hidden="true">
          <WorkVolume {...space} />
        </svg>
        <Image unoptimized src="/tour/housing.webp" width={240} height={240} alt="Enlarged view of the bearing housing" />
        <div className={styles.scale}>
          <b>Printer space</b>
          {workshop.printer[0]} mm cube
        </div>
      </div>
      <div className={styles.toolbar}>
        <span>Time available</span>
        <div role="group" aria-label="Available printer hours" className={styles.choices}>
          {[80, 120].map(option => (
            <button key={option} type="button" aria-pressed={hours === option}
              onClick={() => setHours(option)}>{option} h</button>
          ))}
        </div>
      </div>
      <figcaption className={styles.reading}>
        <strong aria-live="polite" aria-atomic="true">
          {hours >= workshop.runHours && <Check aria-hidden="true" size={16} />}
          The part fits. {availableTime(hours)}
        </strong>
        <span>{workshop.units} parts take an estimated {workshop.runHours} machine hours.</span>
        <span>The dark box shows the part’s outer dimensions, about {workshop.housing.join(" × ")} mm.</span>
      </figcaption>
    </figure>
  );
}

export function OrderUpdate() {
  const [chosen] = useDemoVisit().order;
  return (
    <span className={styles.orderUpdate} role="status" aria-atomic="true">
      {chosen && (
        <>{chosen.units.toLocaleString("en-US")} parts. {usd(chosen.unitCents)} each in-house, {usd(chosen.buyCents)} each outside. {costContext(chosen)}</>
      )}
    </span>
  );
}

const maxCost = Math.max(...quantityViews.map(row => row.unitCents));

function PrintingCosts({ chosen, select }: { chosen: QuantityView; select: (item: QuantityView) => void }) {
  const id = useId();
  return (
    <figure className={styles.visual}>
      <div className={styles.pricePlot} role="group" aria-label="Printing order size">
        <div className={styles.plotHead}><span>Order size</span><span>Cost per part</span></div>
        {quantityViews.map(item => (
          <button type="button" key={item.units} aria-pressed={chosen === item}
            aria-labelledby={id + "-order-" + item.units} aria-describedby={id + "-cost-" + item.units}
            onClick={() => select(item)}>
            <span className={styles.choiceMark} aria-hidden="true">{chosen === item && <Check size={14} />}</span>
            <span id={id + "-order-" + item.units}>{item.units.toLocaleString("en-US")}</span>
            <span className={styles.track} aria-hidden="true">
              <span style={{ width: item.unitCents * 100 / maxCost + "%" }}>
                <span style={{ width: item.laborCents * 100 / item.unitCents + "%" }} />
              </span>
            </span>
            <span id={id + "-cost-" + item.units}>{usd(item.unitCents)}</span>
          </button>
        ))}
        <div className={styles.key}>
          <span>Machine, setup &amp; material</span><span>Labor</span>
        </div>
      </div>
      <figcaption className={styles.reading}>
        <strong>{usd(chosen.unitCents)} each · Filament printing</strong>
        {costContext(chosen)}
        <details className={styles.costDetails}>
          <summary>Printing costs · {usd(chosen.unitCents)} each</summary>
          <dl>
            <div><dt>Printer time</dt><dd>{usd(printingCosts.machine)}</dd></div>
            <div><dt>Plate setup</dt><dd>{usd(printingCosts.setup)}</dd></div>
            <div><dt>PLA filament</dt><dd>{usd(printingCosts.material)}</dd></div>
            <div><dt>Labor</dt><dd>{usd(chosen.laborCents)}</dd></div>
          </dl>
          <p>Estimated printing cost for {chosen.units.toLocaleString("en-US")} parts is {usd(chosen.lowCents)} to {usd(chosen.highCents)} each. This range uses typical rates and hasn’t been checked against completed jobs.</p>
        </details>
      </figcaption>
    </figure>
  );
}

function Estimate({ view }: { view: "quantity" | "decision" }) {
  const [selection, setChosen] = useDemoVisit().order;
  const chosen = selection ?? quantityViews[0];

  function select(item: QuantityView) {
    if (chosen !== item) track("site_order_size_changed");
    setChosen(item);
  }

  if (view === "quantity") return <PrintingCosts chosen={chosen} select={select} />;

  const difference = Math.abs(chosen.buyCents - chosen.unitCents);
  return (
    <figure className={styles.visual}>
      <div className={styles.toolbar}>
        <span>Order size</span>
        <div role="group" aria-label="Make or buy order size" className={styles.choices}>
          {quantityViews.map(item => (
            <button type="button" aria-pressed={item === chosen} key={item.units} onClick={() => select(item)}>
              {item.units.toLocaleString("en-US")}
            </button>
          ))}
        </div>
      </div>
      <div className={styles.compare}>
        <dl>
          <div>
            <dt>In-house</dt>
            <dd>{usd(chosen.unitCents)} <small>each</small></dd>
            <dd>Workshop printer</dd>
          </div>
          <div>
            <dt>Outside</dt>
            <dd>{usd(chosen.buyCents)} <small>each</small></dd>
            <dd>Job shop estimate</dd>
          </div>
        </dl>
      </div>
      <figcaption className={styles.reading}>
        <strong><Info size={16} aria-hidden="true" /> Difference of {usd(difference)} per part</strong>
        Both estimates use typical rates. The outside price falls within the printer’s estimated range of {usd(chosen.lowCents)} to {usd(chosen.highCents)}. Check your shop rate or ask for a quote.
      </figcaption>
    </figure>
  );
}

export function ProductDemo({ view }: { view: Demo }) {
  if (view === "design") return <DesignCheck />;
  if (view === "machine") return <MachineFit />;
  return <Estimate view={view} />;
}
