"use client";

import { useRef } from "react";
import type { AssemblyAnalysis } from "@/lib/verify/assembly";
import { pairMeasurement, scanCoverage } from "@/lib/verify/assembly-review";
import styles from "./assembly-neighbors.module.css";

export function AssemblyCoverage({ analysis }: { analysis: AssemblyAnalysis }) {
  const { summary, warning } = scanCoverage(analysis.interference, analysis.analysis_summary.parts_total);
  return (
    <div className={styles.coverage} role="status">
      {warning && <strong className={styles.warning}>{warning}</strong>}
      <span>{summary}</span>
    </div>
  );
}

export function AssemblyNeighbors({
  analysis,
  selected,
  onSelect,
}: {
  analysis: AssemblyAnalysis;
  selected: string;
  onSelect: (id: string) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const pairs = analysis.interference.pairs.filter(
    (pair) => pair.part_a.id === selected || pair.part_b.id === selected,
  );
  const count = pairs.length;
  function visit(id: string) {
    onSelect(id);
    requestAnimationFrame(() => {
      title.current?.focus({ preventScroll: true });
      title.current?.scrollIntoView({ block: "center" });
    });
  }
  return (
    <section className={styles.box} aria-label="Positioned contacts and overlaps">
      <h3 ref={title} tabIndex={-1} className={styles.title}>
        <span>Neighbors of {selected}</span>
        <span>
          {count} {count === 1 ? "pair" : "pairs"}
        </span>
      </h3>
      {count ? (
        <>
          <p>
            Choose a neighbor to inspect it. Threaded joints can overlap by design. Check the drawing and tolerances.
          </p>
          <ul className={styles.list} aria-label="Measured pairs">
            {pairs.map((pair) => {
              const other = pair.part_a.id === selected ? pair.part_b : pair.part_a;
              const contact = pair.type === "contact";
              const label = contact
                ? pair.min_gap_mm != null && pair.min_gap_mm > 0
                  ? "Near"
                  : "Contact"
                : "Overlap";
              return (
                <li key={other.id}>
                  <button type="button" onClick={() => visit(other.id)} className={styles.row}>
                    <span>
                      <bdi>{other.name || other.id}</bdi>
                      <small>{other.id}</small>
                    </span>
                    <span className={contact ? styles.contact : styles.overlap}>{label}</span>
                    <strong>{pairMeasurement(pair)}</strong>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p>No pairs reported for this position. Check scan coverage before drawing a conclusion.</p>
      )}
    </section>
  );
}
