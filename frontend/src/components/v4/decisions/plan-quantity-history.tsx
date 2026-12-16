"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { R } from "../routes";
import { Back, Badge, Problem, ScreenTitle, Waiting } from "./components";
import { useOperation, useRead } from "./data";
import { stamp, type Usage } from "./domain";
import { projectionSummary, quantitySummary } from "./plan-quantities";
import { QuantityCheck } from "./plan-quantity-check";
import { QuantityProjection } from "./plan-quantity-options";
import { comparisonRows, quantityFacts, type SavedQuantity } from "./plan-quantity-scenario";
import { savedPath, scenarioEndpoint } from "./simulation";

function Comparison({ item }: { item: SavedQuantity }) {
  const previous = useRead<SavedQuantity>(scenarioEndpoint(item.id) + "?version=" + (item.version - 1));
  if (!previous.data)
    return previous.loading ? <Waiting label="Opening previous version…" /> : (
      <Problem error={previous.error} retry={previous.retry} />
    );
  const before = previous.data;
  if (!before.integrity || before.id !== item.id || before.version !== item.version - 1 ||
      before.quantity_kind !== item.quantity_kind)
    return <p role="alert">The previous version could not be compared.</p>;
  const changes = comparisonRows(before.inputs.quantity, item.inputs.quantity);
  return (
    <section className="desk-panel desk-stack" aria-labelledby="comparison-title">
      <h2 id="comparison-title">Version comparison</h2>
      <div className="desk-grid">
        {[before, item].map((entry) => (
          <div key={entry.version}>
            <h3>Version {entry.version}</h3>
            <p>{quantitySummary(entry.report.sector)} {projectionSummary(entry.report.sector)}</p>
          </div>
        ))}
      </div>
      {before.title !== item.title && (
        <p>Previous name · <bdi>{before.title}</bdi></p>
      )}
      {before.usage_version !== item.usage_version && (
        <p>Reference changed from v{before.usage_version} to v{item.usage_version}.</p>
      )}
      {changes.length ? (
        <ul className="desk-list">
          {changes.map(([label, from, to]) => (
            <li key={label}><b>{label}</b> changed from {from} to {to}.</li>
          ))}
        </ul>
      ) : <p>Quantities stayed the same.</p>}
    </section>
  );
}

type Replay = { id: string; version: number; matches: boolean; replayed_sha256: string };

export function QuantityHistory({
  item, usage, refresh, writable,
}: {
  item: SavedQuantity;
  usage: Usage | null;
  refresh: () => void;
  writable: boolean;
}) {
  const action = useOperation();
  const [matches, setMatches] = useState<boolean | null>(null);
  const historical = item.version !== item.latest_version;
  useEffect(() => {
    if (action.error?.status === 403 || action.error?.status === 404) refresh();
  }, [action.error, refresh]);
  function replay() {
    setMatches(null);
    void action.run(
      () => action.submit<Replay>(scenarioEndpoint(item.id) + "/replay?version=" + item.version, {}),
      (receipt) => setMatches(receipt.matches && receipt.id === item.id &&
        receipt.version === item.version && receipt.replayed_sha256 === item.result_sha256),
    );
  }
  return (
    <div className="ph-no-capture" data-private>
      <Back href={R.plan + (usage ? "?usage=" + encodeURIComponent(usage.id) : "")} label="Planning" />
      <ScreenTitle title={item.title} subtitle="Quantity scenario" actions={<Badge status="simulation only" />} />
      <div className="desk-stack">
        <section className="desk-panel desk-stack">
          <div className="desk-spread">
            <h2>Saved version {item.version}</h2>
            <small>{stamp(item.updated_at)}</small>
          </div>
          {usage ? (
            <p>Reference only · <bdi>{usage.design.part_number}</bdi> · <bdi>{usage.site}</bdi>
              {" "}· saved v{item.usage_version} · current v{usage.version}</p>
          ) : <p>Private to you in this workspace.</p>}
          <p>Cost unknown. No prices entered. This calculation cannot authorize purchasing or production.</p>
          {historical ? (
            <p className="desk-warning">You’re reading a previous version. Open the latest version to make changes.</p>
          ) : item.stale || (usage && usage.version !== item.usage_version) ? (
            <p className="desk-warning">The saved reference changed. Check the current requirements before using these quantities.</p>
          ) : null}
          <div className="desk-actions">
            {item.version > 1 && <Link className="btn sm" href={savedPath(item.id, item.version - 1)}>Previous version</Link>}
            {historical && <Link className="btn sm" href={savedPath(item.id)}>Latest version</Link>}
            <button className="btn sm" type="button" disabled={action.busy} onClick={replay}>
              Replay version {item.version}
            </button>
          </div>
          <Problem error={action.error} />
          {matches !== null && (
            <p role="status" className={matches ? "desk-note" : "desk-warning"}>
              {matches ? "Replay matches saved version " + item.version + "." : "Replay differs from the saved result."}
            </p>
          )}
          {historical && (
            <>
              <dl className="desk-grid">
                {[...quantityFacts(item.inputs.quantity)].map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <p>{quantitySummary(item.report.sector)}</p>
              <QuantityProjection answer={item.report.sector} />
            </>
          )}
        </section>
        {!historical && <QuantityCheck usage={usage} refresh={refresh} writable={writable} saved={item} />}
        {item.version > 1 && <Comparison item={item} />}
      </div>
    </div>
  );
}
