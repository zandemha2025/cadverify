"use client";

import { useRef, useState, type FormEvent } from "react";
import { MATERIALS } from "../onboard/first-run";
import { REGIONS } from "../shop/rates-derive";
import type { AssemblyPricing } from "./assembly-calls";
import { retryAssemblyAnalysis } from "./store";

export function PricingInputs({
  id,
  basis,
  busy,
  confirmed,
}: {
  id: number;
  basis: AssemblyPricing;
  busy: boolean;
  confirmed: boolean;
}) {
  const builds = useRef<HTMLInputElement>(null);
  const disclosure = useRef<HTMLDetailsElement>(null);
  const [error, setError] = useState("");
  const annual = basis.assemblies_per_year;
  const label = MATERIALS.find(([k]) => k === basis.material_class)?.[1] ?? basis.material_class;

  function recalculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const raw = String(data.get("builds") ?? "").trim();
    const quantity = raw === "" ? null : Number(raw);
    if (quantity !== null && (!/^\d+$/.test(raw) || quantity < 1 || quantity > 10_000_000)) {
      setError("Enter 1 to 10,000,000 whole assemblies or leave the field blank.");
      builds.current?.focus();
      return;
    }
    setError("");
    if (disclosure.current) {
      disclosure.current.open = false;
      disclosure.current.querySelector("summary")?.focus();
    }
    retryAssemblyAnalysis(id, {
      material_class: String(data.get("material")),
      region: String(data.get("region")),
      assemblies_per_year: quantity,
    });
  }

  return (
    <details ref={disclosure} className="assembly-pricing">
      <summary>
        <b>Pricing inputs</b>
        <span>
          {" "}
          {label} · {basis.region} · {annual == null ? "one build" : annual.toLocaleString("en-US") + " / year"}
        </span>
        <span className="basis-state" role="status">
          {busy
            ? "Recalculating the parts and checking the assembly…"
            : confirmed
              ? ""
              : "These inputs have no result yet."}
        </span>
      </summary>
      <form onSubmit={recalculate} aria-label="Assembly pricing inputs">
        <p>Use one material for the parts you make. Catalog hardware keeps its own size and price assumptions.</p>
        <div className="basis-columns">
          <label>
            Material for made parts
            <select name="material" defaultValue={basis.material_class} disabled={busy}>
              {MATERIALS.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Cost region
            <select name="region" defaultValue={basis.region} disabled={busy}>
              {REGIONS.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Assemblies per year
          <input
            ref={builds}
            name="builds"
            inputMode="numeric"
            autoComplete="off"
            defaultValue={annual ?? ""}
            disabled={busy}
            placeholder="One build"
            aria-invalid={!!error}
            aria-describedby={error ? "assembly-price-error" : "assembly-price-help"}
            onChange={() => setError("")}
          />
        </label>
        {error && (
          <p role="alert" id="assembly-price-error">
            {error}
          </p>
        )}
        <p id="assembly-price-help">
          Leave blank for one build. Annual pricing assumes one lot for the year. The sum above covers one assembly
          and excludes assembly labor.
        </p>
        <button className="btn ink" type="submit" disabled={busy}>
          Recalculate assembly
        </button>
        <p>This sends the same CAD file again for analysis. Changes apply to this session.</p>
      </form>
    </details>
  );
}
