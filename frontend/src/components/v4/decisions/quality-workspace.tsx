"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { R } from "../routes";
import { Back, DownloadFile, Empty, Problem, ScreenTitle, Waiting } from "./components";
import { useRead } from "./data";
import { safeId, stamp, type Usage } from "./domain";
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

function Cases({ usage }: { usage: string | null }) {
  const [pages, page] = useState([0]);
  const offset = pages[pages.length - 1];
  const record = useRead<Usage>(usage ? "/usages/" + usage : null);
  const row = record.data;
  const declaration = row?.requirements.quality;
  const [onlyCurrent, filter] = useState(false);
  const list = useFresh<{ cases: CaseItem[]; next_offset: number | null; can_create: boolean }>(
    endpoint + "?offset=" + offset + "&eligible=" + onlyCurrent + (usage ? "&usage_id=" + usage : ""),
  );
  return (
    <div className="desk-stack">
      <ScreenTitle
        title="Quality records"
        subtitle="Check certificates against a specific lot, facility and drawing revision. Each review stays internal."
        actions={
          list.data?.can_create && (!usage || (row?.active && row.requirements.quantity)) ? (
            <Link href={R.quality + "?new=1" + (usage ? "&usage=" + usage : "")} className="btn ink">
              Request a certificate
            </Link>
          ) : null
        }
      />
      {usage && <Back href={R.queue + "?usage=" + usage} label="Part decision" />}
      {row && list.data && (
        <section className="desk-panel">
          <h2 dir="auto">
            {row.design.part_number} · Rev {row.design.revision} · {row.site}
          </h2>
          {declaration ? (
            <p dir="auto">
              Lot {declaration.lot} · {declaration.specification} · {row.requirements.quantity} pieces
            </p>
          ) : (
            <p>This use has no declared inspection lot. Confirm the lot and specification with its owner.</p>
          )}
          <p>Showing records for this use. Check the lot and requirements version before review.</p>
          <Link href={R.quality}>View all quality records</Link>
        </section>
      )}
      <div className="desk-spread">
        <div className="desk-actions" role="group" aria-label="Filter quality records">
          <button
            className="btn sm"
            aria-pressed={!onlyCurrent}
            onClick={() => {
              filter(false);
              page([0]);
            }}
          >
            All records
          </button>
          <button
            className="btn sm"
            aria-pressed={onlyCurrent}
            onClick={() => {
              filter(true);
              page([0]);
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
              <button className="btn sm" onClick={() => page(pages.slice(0, -1))}>
                Previous records
              </button>
            )}
            {list.data.next_offset !== null && (
              <button className="btn sm" onClick={() => page([...pages, list.data!.next_offset!])}>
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

function Inspections({ evidence, title }: { evidence: CaseDetail["inspection"]; title: string }) {
  return (
    <section className="desk-panel">
      <h2>{title}</h2>
      {evidence.truncated && <p>Showing the first 100 results. This lot stays on hold.</p>}
      {!evidence.inspections.length && <p>No imported inspection was attached at this version.</p>}
      {evidence.inspections.map((item, i) => (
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
  );
}

function Evidence({ record }: { record: CaseDetail }) {
  const c = record.certificate;
  return (
    <>
      {c && (
        <section className="desk-panel">
          <h2>Certificate evidence</h2>
          <p>A member entered this reference. Check the original document and issuer independently.</p>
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
        <Inspections title="Current imported inspections" evidence={record.inspection} />
      )}
      {record.inspection_at_record && (record.historical || record.inspection_changed) && (
        <Inspections
          title={"Imported inspections at version " + record.version}
          evidence={record.inspection_at_record}
        />
      )}
    </>
  );
}

function OneCase({ id, version }: { id: string; version: string | null }) {
  const path = endpoint + "/" + id;
  const result = useFresh<CaseDetail>(path + (version ? "?version=" + version : ""));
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
            {item.integrity && (
              <DownloadFile path={path + "/export?version=" + item.version} label="Download evidence" />
            )}
            {item.historical && (
              <Link className="btn sm" href={R.quality + "?case=" + id}>
                Open latest version
              </Link>
            )}
          </>
        }
      />
      <section className="desk-panel">
        <div className="desk-spread">
          {item.historical ? (
            <span className="desk-badge" data-state="expired">
              Past version
            </span>
          ) : (
            <StatusTag status={item.status} />
          )}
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
            "Submitted by": "Member " + item.submitted_by,
            "Reviewed by": item.reviewer ? "Member " + item.reviewer : "No recorded decision",
          }}
        />
        <p>Dates include the last day in UTC. A quality record cannot release a part or place an order.</p>
      </section>
      <Evidence record={item} />
      {!item.historical && <QualityActions record={item} key={item.version} onSaved={result.retry} />}
      <details className="desk-fold">
        <summary>Evidence fingerprint</summary>
        <p>Version {item.version} · SHA-256</p>
        <code>{item.snapshot_sha256}</code>
      </details>
      <details className="desk-fold">
        <summary>Review history</summary>
        <ul className="desk-list">
          {item.history.map((h) => (
            <li key={h.version}>
              <b>
                Version {h.version} · {h.action}
              </b>
              {h.version !== item.version && (
                <Link className="btn sm" href={R.quality + "?case=" + id + "&version=" + h.version}>
                  View version {h.version}
                </Link>
              )}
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
  const version = params.get("version");
  const usage = safeId(params.get("usage"));
  if (
    ["usage", "case", "version", "new"].some((k) => params.getAll(k).length > 1) ||
    (params.has("usage") && !usage) ||
    (params.has("case") && !id) ||
    (id && (usage || params.has("new"))) ||
    (version !== null && (!id || !/^[1-9][0-9]{0,9}$/.test(version) || Number(version) > 2147483647))
  ) {
    return (
      <Empty title="Invalid quality record link">
        <Link href={R.quality}>Open quality records</Link>
      </Empty>
    );
  }
  if (id) return <OneCase key={id + ":" + version} id={id} version={version} />;
  if (params.get("new") === "1")
    return (
      <div className="desk-stack">
        <Back href={R.quality} label="Quality records" />
        <ScreenTitle title="New quality record" />
        <NewCase key={usage} usage={usage} />
      </div>
    );
  return <Cases key={usage} usage={usage} />;
}
