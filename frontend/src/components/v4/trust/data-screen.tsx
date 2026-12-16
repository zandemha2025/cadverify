"use client";

import * as React from "react";
import { Content, Panel, Sheet } from "../ui";
import { AccountFrame, AccountHead } from "../account/frame";
import { getOrgs } from "../account/api";
import { R } from "../routes";
import { DATA_PAGE, REVIEW, SECTIONS, SERVICES, SERVICES_NOTE, hostingSection, type DeploymentFacts, type FactSection } from "./facts";
import "./trust.css";

function Section({ s, children }: { s: FactSection; children?: React.ReactNode }) {
  return (
    <Panel title={s.title} id={s.id} actions={s.link ? <a href={s.link.href}>{s.link.label}</a> : undefined}>
      {s.note && <p className="t-foot" dir="auto">{s.note}</p>}
      {children}
      <dl className="t-rows">
        {s.rows.map((r) => (
          <div key={r.k} style={{ display: "contents" }}>
            <dt>{r.k}</dt>
            <dd dir="auto">{r.v}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

function Hosting() {
  const [deployment, setDeployment] = React.useState<DeploymentFacts | null>();
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    const controller = new AbortController();
    fetch("/api/proxy/deployment", {
      cache: "no-store",
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!controller.signal.aborted) setDeployment(d?.file_storage && d.declared ? d : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDeployment(null);
      });
    return () => controller.abort();
  }, [attempt]);
  return (
    <Section s={hostingSection(deployment ?? null)}>
      {deployment === undefined && <p className="t-foot" role="status">Checking deployment settings…</p>}
      {deployment === null && (
        <p className="t-foot" role="status">
          Couldn’t load deployment settings.{" "}
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              setDeployment(undefined);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </p>
      )}
    </Section>
  );
}

export function DataScreen() {
  const [admin, setAdmin] = React.useState(false);
  React.useEffect(() => {
    getOrgs().then(
      ({ organizations, active_org_id }) => setAdmin(organizations.some((x) => x.org_id === active_org_id && x.org_role === "admin")),
      () => setAdmin(false),
    );
  }, []);
  return (
    <AccountFrame label={DATA_PAGE.title}>
      <AccountHead title={DATA_PAGE.title} meta={DATA_PAGE.meta.map((m) => <span key={m}>{m}</span>)} />
      <Content>
        <div className="t-page">
          {SECTIONS.map((s) => (
            <React.Fragment key={s.id}>
              <Section s={s}>
                {s.id === REVIEW.id && (
                  <p className="t-foot">
                    {admin
                      ? <a href={R.controls}>Review organization controls</a>
                      : "Ask an administrator to review organization controls."}
                  </p>
                )}
              </Section>
              {s.id === "transit" && <Hosting />}
            </React.Fragment>
          ))}
          <Panel title="Services that can receive data" id="services">
            <p className="t-foot" dir="auto">{SERVICES_NOTE}</p>
            <table className="t-svc">
              <thead>
                <tr>
                  <th scope="col">Service</th>
                  <th scope="col">What it gets</th>
                  <th scope="col">When</th>
                </tr>
              </thead>
              <tbody>
                {SERVICES.map((x) => (
                  <tr key={x.name}>
                    <td>{x.name}</td>
                    <td>{x.gets}</td>
                    <td>{x.when}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="t-foot">
              <a href="/privacy">Privacy</a> · <a href="/security">Security</a> · <a href="/dpa">Data processing</a>
            </p>
          </Panel>
        </div>
      </Content>
      <Sheet label="In short">
        <div className="top">
          <h2 className="stitle">In short</h2>
          <p className="smeta">A CAD file you check</p>
        </div>
        <ul className="t-short">
          {SECTIONS.filter((s) => s.short).map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`}>{s.title}</a>
              <span>{s.short}</span>
            </li>
          ))}
        </ul>
      </Sheet>
    </AccountFrame>
  );
}
