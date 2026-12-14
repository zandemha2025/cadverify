"use client";

import { workspaceFetchRequired } from "../../../lib/workspace-binding.ts";
import * as React from "react";
import { API_BASE } from "@/lib/api-base";
import { pressureInput, readPressureScreen, validPressure, type PressureResult } from "./pressure-screen-model";

const grades = ["316L", "AISI 4130", "AISI 4140", "ASTM A105", "ASTM A182 F22", "Duplex 2205", "Super Duplex 2507"];
const noResult = "No reliable result for this request. Check the file and try again.";

export function PressureScreen({ partKey, stl, blocked }: { partKey: string | null; stl: boolean; blocked: string | null }) {
  const [rated, setRated] = React.useState("");
  const [grade, setGrade] = React.useState("");
  const [units, setUnits] = React.useState("");
  const [result, setResult] = React.useState<PressureResult | null>(null);
  const [busy, setBusy] = React.useState(false);
  const outcome = React.useRef<HTMLDivElement>(null);
  const inputs = pressureInput(rated, grade, stl, units);
  const invalidRating = !!rated && !validPressure(rated);

  React.useEffect(() => {
    if (result && window.matchMedia("(max-width:900px)").matches) {
      outcome.current?.scrollIntoView({ block: "nearest" });
    }
  }, [result]);

  async function screen() {
    if (!partKey || !inputs || blocked || busy) return;
    setBusy(true);
    setResult(null);
    try {
      const response = await workspaceFetchRequired(`${API_BASE}/parts/${encodeURIComponent(partKey)}/pressure-screen`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(inputs),
      });
      const trial = response.ok ? readPressureScreen(await response.json(), partKey, inputs) : null;
      const message = response.status === 404 ? "No stored CAD is available for this part."
        : response.status === 429 ? "The check limit or server capacity was reached. Try again later."
        : response.status === 403 ? "You need permission to check this part." : noResult;
      setResult(trial ?? { heading: "Screen unavailable", message });
    } catch {
      setResult({ heading: "Screen unavailable", message: noResult });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Pressure wall screen" style={{ margin: "14px 12px", fontSize: 12.5, lineHeight: 1.5, overflowWrap: "anywhere" }}>
      <b>Pressure wall screen · Unreviewed</b>
      <p style={{ margin: "4px 0 8px", color: "var(--ink2)" }}>
        Review the geometry of a straight, concentric tube. The declared pressure and grade are unverified.
        A qualified specialist must assess the duty and design evidence before any service decision.
      </p>
      {blocked || !partKey ? <span>{blocked || "A stored CAD file is required."}</span> : (
        <details>
          <summary style={{ cursor: "pointer" }}>Enter a rated pressure and grade</summary>
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: "minmax(0, 1fr)", marginTop: 8 }}>
            <label className="field">
              Rated pressure, bar
              <input inputMode="decimal" value={rated} disabled={busy} aria-invalid={invalidRating}
                onChange={(e) => { setResult(null); setRated(e.target.value); }} />
            </label>
            {invalidRating && <span role="alert">Enter more than 0 and at most 1000 bar. Use a decimal point.</span>}
            <label className="field">
              Declared grade
              <select disabled={busy} value={grade} onChange={(e) => { setResult(null); setGrade(e.target.value); }}>
                <option value="">Choose the exact grade</option>
                {grades.map((g) => <option key={g}>{g}</option>)}
              </select>
            </label>
            {stl && (
              <label className="field">
                STL source units
                <select disabled={busy} value={units} onChange={(e) => { setResult(null); setUnits(e.target.value); }}>
                  <option value="">Confirm the file units</option>
                  <option value="mm">Millimeters</option>
                  <option value="inch">Inches</option>
                </select>
              </label>
            )}
            <button className="btn sm ink" type="button" disabled={!inputs || busy} onClick={() => void screen()}>
              {busy ? "Measuring wall…" : "Screen stored CAD"}
            </button>
            <div ref={outcome} className="pressure-result" role="status" aria-live="polite">
              {result && <><b>{result.heading}</b><div>{result.message}</div>
                {result.gaps && <details><summary style={{cursor:"pointer"}}>Missing evidence ({result.gaps.length})</summary>
                  <ul>{result.gaps.map(key=><li key={key}>{key}</li>)}</ul>
                </details>}
              </>}
            </div>
          </div>
        </details>
      )}
    </section>
  );
}
