"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { R } from "../routes";
import { Back, DownloadFile, Empty, Problem, ScreenTitle, Waiting } from "./components";
import { useRead } from "./data";
import { safeId, stamp } from "./domain";
import { NewCase, QualityActions } from "./quality-forms";
import { endpoint, labels, type CaseDetail, type CaseItem, type Status } from "./quality-model";

function StatusTag({ status }: { status: Status }) {
  const tone = status === "current" ? "ready" : status === "stale" ? "expired" : "hold";
  return (
    <span className="desk-badge" data-state={tone}>
      {labels[status]}
    </span>
  );
}

function useFresh<T>(path: string) {
  const state = useRead<T>(path);
  const refresh = state.revalidate;
  useEffect(() => {
    function check() {
      if (!document.hidden) refresh();
    }
    const timer = window.setInterval(check, 60000);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [refresh]);
  return state;
}

function Cases() {
  const [offset, page] = useState(0);
  const [onlyCurrent, filter] = useState(false);
  const list = useFresh<{ cases: CaseItem[]; next_offset: number | null }>(
    endpoint + "?offset=" + offset + "&eligible=" + onlyCurrent,
  );
  return (
    <div className="desk-stack">
      <ScreenTitle
        title="Quality records"
        subtitle="Check certificates against a specific lot, facility and drawing revision. Each review stays internal."
        actions={
          <Link href={R.quality + "?new=1"} className="btn ink">
            Request a certificate
          </Link>
        }
      />
      <div className="desk-spread">
        <div className="desk-actions" role="group" aria-label="Filter quality records">
          <button
            className="btn sm"
            aria-pressed={!onlyCurrent}
            onClick={() => {
              filter(false);
              page(0);
            }}
          >
            All records
          </button>
          <button
            className="btn sm"
            aria-pressed={onlyCurrent}
            onClick={() => {
              filter(true);
              page(0);
            }}
          >
            Eligible certificates
          </button>
        </div>
        <button type="button" className="btn sm" onClick={list.retry}>
          Refresh list
        </button>
      </div>
      {list.loading && <Waiting />}
      <Problem error={list.error} retry={list.retry} />
      {list.data && (
        <>
          {list.data.cases.length ? (
            <ul className="desk-list desk-panel">
              {list.data.cases.map((item) => (
                <li className="desk-spread" key={item.id}>
                  <div>
                    <b dir="auto">
                      {item.scope.part} · {item.scope.lot}
                    </b>
                    <p dir="auto">
                      {item.scope.site} · Rev {item.scope.revision} · {item.scope.quantity.toLocaleString()}{" "}
                      pieces
                    </p>
                    <small dir="auto">
                      {item.scope.specification} · {stamp(item.recorded_at)}
                    </small>
                  </div>
                  <div className="desk-actions">
                    <StatusTag status={item.status} />
                    <Link className="btn sm" href={R.quality + "?case=" + item.id}>
                      Open record
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={onlyCurrent ? "No eligible certificates on this page" : "No quality records yet"}>
              <p>
                {onlyCurrent
                  ? "Only current, independently reviewed certificates appear here."
                  : "Request a missing certificate or ask the usage owner for a quality assignment."}
              </p>
            </Empty>
          )}
          <div className="desk-actions">
            {offset > 0 && (
              <button className="btn sm" onClick={() => page(Math.max(0, offset - 25))}>
                Previous records
              </button>
            )}
            {list.data.next_offset !== null && (
              <button className="btn sm" onClick={() => page(offset + 25)}>
                Next records
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Facts({ values }: { values: Record<string, string | number | null> }) {
  return (
    <dl className="desk-facts">
      {Object.entries(values).map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd dir="auto">{value ?? "Not recorded"}</dd>
        </div>
      ))}
    </dl>
  );
}

function Evidence({ record }: { record: CaseDetail }) {
  const c = record.certificate;
  return (
    <>
      {c && (
        <section className="desk-panel">
          <h2>Certificate evidence</h2>
          <Facts
            values={{
              Reference: c.reference,
              Issuer: c.issuer,
              Facility: c.site,
              Lot: c.lot,
              Specification: c.specification,
              Quantity: c.quantity,
              Issued: c.issued,
              "Valid through": c.expires,
            }}
          />
          <h3>Inspection</h3>
          <Facts
            values={{
              Plan: c.inspection_plan,
              Inspected: c.inspected,
              Characteristic: c.characteristic,
              Measured: c.measured + " " + c.unit,
              Limits: c.lower + " to " + c.upper + " " + c.unit,
              Samples: c.samples,
              "First article": c.first_article,
            }}
          />
          <small>Document SHA-256</small>
          <p>
            <code>{c.sha256}</code>
          </p>
        </section>
      )}
      {record.exception && (
        <section className="desk-panel">
          <h2>Exception scope</h2>
          <Facts
            values={{
              Quantity: record.exception.quantity,
              "Valid through": record.exception.expires,
              "Original request": record.submission_reason,
            }}
          />
          <p>An exception does not make a certificate eligible.</p>
        </section>
      )}
      {!!record.inspection.inspections.length && (
        <section className="desk-panel">
          <h2>Imported inspections</h2>
          {record.inspection.truncated && <p>Showing the first 100 results. This lot stays on hold.</p>}
          {record.inspection.inspections.map((item, i) => (
            <Facts
              key={item.sha256 + i}
              values={{
                Reference: item.certificate,
                Plan: item.inspection_plan,
                Characteristic: item.characteristic,
                Samples: item.sample_count,
                Result: item.result ? item.result + " " + item.unit : null,
                "First article": item.first_article,
                Disposition: item.disposition,
              }}
            />
          ))}
        </section>
      )}
    </>
  );
}

function OneCase({ id }: { id: string }) {
  const path = endpoint + "/" + id;
  const result = useFresh<CaseDetail>(path);
  const item = result.data;
  if (!item)
    return (
      <>
        <Back href={R.quality} label="Quality records" />
        {result.loading && <Waiting />}
        <Problem error={result.error} retry={result.retry} />
      </>
    );
  const s = item.scope;
  return (
    <div className="desk-stack">
      <Back href={R.quality} label="Quality records" />
      <ScreenTitle
        title={"Lot " + s.lot}
        subtitle={
          <bdi>
            {s.part} · Rev {s.revision} · {s.site}
          </bdi>
        }
        actions={
          <>
            <button className="btn sm" type="button" onClick={result.retry}>
              Refresh record
            </button>
            <DownloadFile path={path + "/export"} label="Download evidence" />
          </>
        }
      />
      <section className="desk-panel">
        <div className="desk-spread">
          <StatusTag status={item.status} />
          <small>
            Version {item.version} · {stamp(item.recorded_at)}
          </small>
        </div>
        <div role="status" className={item.eligible ? "desk-note" : "desk-warning"}>
          {!item.reasons.length ? (
            <p>
              {item.eligible
                ? "Certificate matches this scope."
                : "Exception recorded for the limited quantity and period."}
            </p>
          ) : (
            item.reasons.map((reason) => <p key={reason}>{reason}</p>)
          )}
          <p dir="auto">{item.reason}</p>
        </div>
        <Facts
          values={{
            Specification: s.specification,
            Quantity: s.quantity,
            Duty: s.duty,
            Process: s.process,
            "Requirements version": item.usage_version,
          }}
        />
        <p>Dates include the last day in UTC. A quality record cannot release a part or place an order.</p>
      </section>
      <Evidence record={item} />
      <QualityActions record={item} key={item.version} onSaved={result.retry} />
      <details className="desk-fold">
        <summary>Review history</summary>
        <ul className="desk-list">
          {item.history.map((h) => (
            <li key={h.version}>
              <b>
                Version {h.version} · {h.action}
              </b>
              <p dir="auto">{h.reason}</p>
              <small>
                Member {h.actor} · {stamp(h.recorded_at)}
              </small>
            </li>
          ))}
        </ul>
        {item.version > item.history.length && (
          <small>Showing the latest {item.history.length} events.</small>
        )}
      </details>
    </div>
  );
}

export function Quality() {
  const params = useSearchParams();
  const id = safeId(params.get("case"));
  if (id) return <OneCase key={id} id={id} />;
  if (params.get("new") === "1")
    return (
      <div className="desk-stack">
        <Back href={R.quality} label="Quality records" />
        <ScreenTitle title="New quality record" />
        <NewCase />
      </div>
    );
  return <Cases />;
}
