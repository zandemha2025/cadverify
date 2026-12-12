"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { RotateCcw, RotateCw } from "lucide-react";
import type { ViewerApi, ViewerHighlight, ViewerState } from "../part/viewer";
import { DownloadFile, Waiting } from "./components";
import { useRequests } from "./data";
import { formatDay, type Usage } from "./domain";
import "./engineering-geometry.css";
import type { Inspection } from "./engineering-review";

const Viewer = dynamic(() => import("../part/viewer"), { ssr: false });

function Stage({
  path,
  highlight,
  inspection,
  reset,
}: {
  path: string;
  highlight: ViewerHighlight | null;
  inspection: Inspection | null;
  reset?: () => void;
}) {
  const { resource } = useRequests();
  const [state, showState] = useState<ViewerState>("loading");
  const [xray, toggle] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inspection && state === "ready" && window.matchMedia("(max-width: 900px)").matches) {
      stage.current?.focus({ preventScroll: true });
      stage.current?.scrollIntoView({ block: "start" });
    }
  }, [inspection, state]);
  const controller = useRef<ViewerApi | null>(null);
  return (
    <>
      <div
        ref={stage}
        tabIndex={-1}
        className="desk-geometry"
        role="group"
        aria-label="Part in 3D"
        data-render={state}
      >
        <Viewer
          url={resource(path)}
          highlight={highlight}
          xray={xray}
          controllerRef={controller}
          onState={showState}
        />
        {state === "loading" && <Waiting label="Preparing the 3D view…" />}
        {state === "nowebgl" && (
          <p role="status">3D rendering is unavailable in this browser. Check the source file instead.</p>
        )}
        {state === "failed" && (
          <p role="alert">
            The preview is unavailable. Refresh to check your access, the source file and the current revision.
          </p>
        )}
      </div>
      {state === "ready" && inspection && (
        <div className="desk-note engineering-notice" role="status">
          <strong>{inspection.caption}</strong>
          <span>Highlighted faces touch the measured ends.</span>
        </div>
      )}
      {state === "ready" && (
        <div className="desk-actions">
          <button className="btn sm" type="button" onClick={() => controller.current?.turnBy(-Math.PI / 4)}>
            <RotateCcw size={14} aria-hidden />
            Turn left
          </button>
          <button className="btn sm" type="button" onClick={() => controller.current?.turnBy(Math.PI / 4)}>
            <RotateCw size={14} aria-hidden />
            Turn right
          </button>
          <button className="btn sm" type="button" onClick={() => toggle((x) => !x)} aria-pressed={xray}>
            X-ray
          </button>
          {inspection && (
            <button type="button" className="btn sm" onClick={reset}>
              Show all bodies
            </button>
          )}
          {highlight && (
            <button className="btn sm" type="button" onClick={() => controller.current?.turnToHighlight()}>
              Show finding
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function Geometry({
  row,
  highlight = null,
  inspection,
  reset,
}: {
  row: Usage;
  highlight?: ViewerHighlight | null;
  inspection?: Inspection | null;
  reset?: () => void;
}) {
  const [attempt, retry] = useState(0);
  const base = "/usages/" + row.id;
  const query = "?expected_version=" + row.version;
  const d = row.design;
  const focus = inspection?.usage === row.id && inspection.version === row.version ? inspection : null;
  const path = (focus?.path ?? base + "/preview.glb") + query;
  return (
    <aside className="desk-panel desk-drawing" aria-label="Drawing and geometry">
      <div className="desk-spread">
        <h2>Drawing · {d.units}</h2>
        <span className="desk-label">{d.lifecycle === "draft" ? "Draft drawing" : "Release recorded"}</span>
      </div>
      {row.active ? (
        <Stage
          key={path + "-" + attempt}
          path={path}
          highlight={focus?.highlight ?? highlight}
          inspection={focus}
          reset={reset}
        />
      ) : (
        <p>Outside the effective period. Geometry and downloads are unavailable.</p>
      )}
      <dl className="desk-facts">
        <div>
          <dt>Source</dt>
          <dd dir="auto">
            {d.source} · {d.evidence}
          </dd>
        </div>
        <div>
          <dt>Revision and iteration</dt>
          <dd>
            {d.revision} · {d.iteration} · {d.configuration}
          </dd>
        </div>
        <div>
          <dt>Effective from</dt>
          <dd>
            {formatDay(d.valid_from)}
            {d.valid_to && " to " + formatDay(d.valid_to)}
          </dd>
        </div>
        <div>
          <dt>File SHA-256</dt>
          <dd>
            <code>{row.mesh_hash}</code>
          </dd>
        </div>
      </dl>
      {row.active && (
        <div className="desk-actions">
          <DownloadFile path={base + "/source" + query} label="Original CAD" />
          <button className="btn ghost sm" type="button" onClick={() => retry((n) => n + 1)}>
            Refresh geometry
          </button>
        </div>
      )}
    </aside>
  );
}
