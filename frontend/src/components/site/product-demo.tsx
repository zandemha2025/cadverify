"use client";

import Image from "next/image";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Check, Info } from "lucide-react";
import { track } from "@/lib/analytics";
import { WorkVolume } from "@/components/work-volume";
import { workVolume } from "@/lib/work-volume";
import { availableTime, workshop, costContext, quantityViews, usd, type QuantityView } from "@/lib/site/product-demo";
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
  const [hours, setHours] = useState(80);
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
        <strong><Check aria-hidden="true" size={16} /> Fits the workshop printer</strong>
        <span>The dark box shows the part’s outer dimensions, about {workshop.housing.join(" × ")} mm.</span>
        <span aria-live="polite" aria-atomic="true">
          {workshop.units} parts take an estimated {workshop.runHours} machine hours. <b>{availableTime(hours)}</b>
        </span>
      </figcaption>
    </figure>
  );
}

const OrderContext = createContext<[QuantityView | null, (selection: QuantityView) => void] | null>(null);

export function DemoOrder({ children }: { children: ReactNode }) {
  const order = useState<QuantityView | null>(null);
  const [chosen] = order;
  return (
    <OrderContext.Provider value={order}>
      {children}
      <span className={styles.orderUpdate} role="status" aria-atomic="true">
        {chosen && (
          <>{chosen.units.toLocaleString("en-US")} parts. {usd(chosen.unitCents)} each in-house, {usd(chosen.buyCents)} each outside. {costContext(chosen)}</>
        )}
      </span>
    </OrderContext.Provider>
  );
}

function Estimate({ view }: { view: "quantity" | "decision" }) {
  const order = useContext(OrderContext);
  if (!order) throw new Error("Wrap pricing previews in DemoOrder");
  const [selection, setChosen] = order;
  const chosen = selection ?? quantityViews[0];
  const quantity = chosen.units.toLocaleString("en-US");
  const compare = view === "decision";
  const difference = Math.abs(chosen.buyCents - chosen.unitCents);
  const orderSize = (
    <div className={styles.toolbar}>
      <span>Order size</span>
      <div role="group" aria-label={compare ? "Make or buy order size" : "Printing order size"} className={styles.choices}>
        {quantityViews.map(item => (
          <button type="button" aria-pressed={item === chosen} key={item.units} onClick={() => {
            if (chosen !== item) track("site_order_size_changed");
            setChosen(item);
          }}>
            {item.units.toLocaleString("en-US")}
          </button>
        ))}
      </div>
    </div>
  );

  if (!compare) {
    return (
      <figure className={styles.visual}>
        {orderSize}
        <Image unoptimized className={styles.chart} width={1200} height={560} src={"/tour/cost-" + chosen.units + ".webp"}
          alt={"Filament printing costs an estimated " + usd(chosen.unitCents) + " each at " + quantity + " parts. Dashed lines require a design change."} />
        <figcaption className={styles.reading}>
          <strong>{usd(chosen.unitCents)} each · Filament printing</strong>
          {costContext(chosen)}
        </figcaption>
      </figure>
    );
  }

  return (
    <figure className={styles.visual}>
      {orderSize}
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
        Both estimates use typical rates for filament printing. A supplier quote or a different machine rate can change the decision.
      </figcaption>
    </figure>
  );
}

export function ProductDemo({ view }: { view: Demo }) {
  if (view === "design") return <DesignCheck />;
  if (view === "machine") return <MachineFit />;
  return <Estimate view={view} />;
}
