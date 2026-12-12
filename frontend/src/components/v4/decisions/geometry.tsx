"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { RotateCcw, RotateCw } from "lucide-react";
import type { ViewerApi, ViewerHighlight, ViewerState } from "../part/viewer";
import { DownloadFile, Waiting } from "./components";
import { resource } from "./data";
import { formatDay, type Usage } from "./domain";

const Viewer = dynamic(() => import("../part/viewer"), { ssr: false });

function Stage({ path, highlight }: { path: string; highlight: ViewerHighlight | null }) {
  const [state, showState] = useState<ViewerState>("loading");
  const [xray, toggle] = useState(false);
  const controller = useRef<ViewerApi | null>(null);
  return (
    <>
      <div className="desk-geometry" role="group" aria-label="Part in 3D" data-render={state}>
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

export function Geometry({ row, highlight = null }: { row: Usage; highlight?: ViewerHighlight | null }) {
  const [attempt, retry] = useState(0);
  const base = "/usages/" + row.id;
  const query = "?expected_version=" + row.version;
  const d = row.design;
  return (
    <aside className="desk-panel desk-drawing" aria-label="Drawing and geometry">
      <div className="desk-spread">
        <h2>Drawing · {d.units}</h2>
        <span className="desk-label">{d.lifecycle === "draft" ? "Draft drawing" : "Release recorded"}</span>
      </div>
      {row.active ? (
        <Stage key={base + query + "-" + attempt} path={base + "/preview.glb" + query} highlight={highlight} />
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
