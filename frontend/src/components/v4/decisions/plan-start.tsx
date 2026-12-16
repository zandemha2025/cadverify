"use client";

import { useEffect, useState, type FormEvent } from "react";
import { R } from "../routes";
import { Back, Badge, Problem, Save, ScreenTitle } from "./components";
import { RequestProblem, useOperation } from "./data";
import type { Usage } from "./domain";
import type { Issue } from "./plan-quantities";
import { fullPlan, matchesFullPlan, planSections } from "./plan-new";
import { canSaveScenario, type Sector, type Simulation } from "./simulation";

export function PlanStart({
  sector, usage, refresh, writable, complete,
}: {
  sector: Sector;
  usage: Usage | null;
  refresh: () => void;
  writable: boolean;
  complete: (result: Simulation & { title: string }) => void;
}) {
  const [issue, setIssue] = useState<Issue>();
  const [version] = useState(usage?.version);
  const request = useOperation();
  const changed = usage && version !== usage.version;
  const inactive = usage?.active === false;

  useEffect(() => {
    if (request.error && [403, 404, 409].includes(request.error.status)) refresh();
  }, [request.error, refresh]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inactive || request.busy) return;
    const form = event.currentTarget;
    const entry = fullPlan(sector, new FormData(form), usage);
    if ("issue" in entry) {
      setIssue(entry.issue);
      form.querySelector<HTMLElement>("[name=" + entry.issue.field + "]")?.focus();
      return;
    }
    setIssue(undefined);
    void request.run(async () => {
      const result = await request.submit<Simulation>("/planning/preview", entry.request);
      if (!matchesFullPlan(result, entry.request))
        throw new RequestProblem(409, "The preview differs from the submitted plan. Check the reference and try again.");
      return { ...result, title: entry.title };
    }, complete);
  }

  return (
    <>
      <Back href={R.plan + (usage ? "?usage=" + usage.id : "")} label="Planning" />
      <ScreenTitle
        title={sector === "spares" ? "Plan spare parts" : "Plan footwear tooling"}
        subtitle="Use only information you have permission to share. Preview the calculation before saving. You can attach worksheets after preview."
        actions={<Badge status="simulation only" />}
      />
      {usage && (
        <div className="desk-note">
          Reference only · <b dir="auto">{usage.design.part_number}</b> · {usage.site} · v{usage.version}
        </div>
      )}
      <form
        className="desk-stack plan-new ph-no-capture"
        aria-label="New simulation"
        data-private
        autoComplete="off"
        noValidate
        onSubmit={submit}
        onChange={(event) => {
          const control: EventTarget = event.target;
          if ((control instanceof HTMLInputElement || control instanceof HTMLSelectElement) && control.name === issue?.field) {
            setIssue(undefined);
          }
          if (request.error) request.clear();
        }}
      >
        {planSections[sector].map((group, index) => (
          <section key={group.title} className="desk-panel">
            <div className="plan-section">
              <div>
                <span className="desk-label">Step {index + 1} of {planSections[sector].length}</span>
                <h2 id={"plan-step-" + index}>{group.title}</h2>
                <p>{group.hint}</p>
              </div>
              <fieldset className="desk-grid" disabled={request.busy} aria-labelledby={"plan-step-" + index}>
                {group.fields.map(([name, label, format = "text", optional]) => {
                  const invalid = issue?.field === name;
                  const props = {
                    id: "plan-start-" + name,
                    name,
                    required: !optional && !group.together,
                    "aria-invalid": invalid,
                    "aria-describedby": invalid ? "plan-entry-problem" : undefined,
                  };
                  return (
                    <div className="desk-field" key={name}>
                      <label htmlFor={props.id}>{label}{optional && " (optional)"}</label>
                      {typeof format === "object" ? (
                        <select {...props} defaultValue="">
                          <option value="">{optional ? "Unknown" : "Choose"}</option>
                          {Object.entries(format).map(([key, text]) => (
                            <option key={key} value={key}>{text}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          {...props}
                          dir="auto"
                          inputMode={format === "amount" ? "decimal" : format === "text" || format === "currency" ? "text" : "numeric"}
                        />
                      )}
                      {invalid && <small id="plan-entry-problem" role="alert">{issue.message}</small>}
                    </div>
                  );
                })}
              </fieldset>
            </div>
          </section>
        ))}
        <div className="desk-panel">
          {inactive ? (
            <p className="desk-warning">This reference is inactive. You can keep your entries here until it is active again.</p>
          ) : changed && (
            <p role="status" className="desk-warning">
              The reference changed. Check your entries against version {usage.version} before previewing.
            </p>
          )}
          <Problem error={request.error} />
          <div className="desk-actions">
            <Save label="Preview simulation" busy={request.busy} disabled={inactive} />
            <small>
              {!canSaveScenario(writable, usage, false)
                ? "Preview only. Saving requires write access."
                : usage
                  ? "Saving shares the plan with people who can read this reference."
                  : "Only you can open this plan after saving."}
            </small>
          </div>
        </div>
      </form>
    </>
  );
}
