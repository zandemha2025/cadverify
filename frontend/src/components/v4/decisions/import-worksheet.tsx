import { useRef, useState } from "react";
import { Field, Problem, Save } from "./components";
import { useOperation } from "./data";
import { practiceContent, readContents } from "./import-model";
import {
  pairs,
  stock,
  samples,
  sampleName,
  separator,
  type Sheet,
  type Kind,
  type Columns,
  type Separator,
  type Format,
} from "./import-worksheet-model";

type Props = {
  prior: Sheet | null;
  done: (id: string) => void;
  cancel: () => void;
  mark: (dirty: boolean) => void;
};

export function Worksheet({ prior, done, cancel, mark }: Props) {
  const basis = prior?.evidence.policy;
  const op = useOperation();
  const picker = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<Kind>(basis?.kind ?? "stock");
  const [label, name] = useState(basis?.label ?? "");
  const [asOf, date] = useState(basis?.as_of ?? "");
  const [delimiter, separate] = useState<Separator>(basis?.delimiter ?? "comma");
  const [numbers, format] = useState<Format>(basis?.numbers ?? "plain");
  const [header, line] = useState(String(basis?.header ?? 1));
  const [content, setContent] = useState("");
  const [reading, read] = useState(false);
  const [error, warn] = useState("");
  const [file, setFile] = useState("");
  const [sample, practice] = useState(basis?.sample ?? false);
  const mixed = !!basis && !basis.sample && sample;
  const [columns, inspect] = useState<Columns | null>(null);
  const [mapping, map] = useState<Record<string, string>>({});
  const [site, location] = useState(basis?.single_site ?? "");
  const [unit, confirmUnit] = useState(basis?.unit_confirmed ?? false);
  const [reserved, exclude] = useState(basis?.reservations_excluded ?? false);
  const [yieldPercent, yieldRate] = useState(String(basis?.assumed_yield ?? ""));
  const [capacity, limit] = useState(String(basis?.capacity ?? ""));
  const fields = kind === "stock" ? stock : pairs;
  const busy = reading || op.busy;
  const selection = { content, delimiter, kind, header: Number(header) };
  const fileUrl = "data:text/plain;charset=utf-8," + encodeURIComponent(samples[kind]);

  function revise() {
    inspect(null);
    warn("");
    op.clear();
  }
  function replaceText(text: string, filename = "") {
    revise();
    if (practiceContent(text)) practice(true);
    setContent(text);
    setFile(filename);
    mark(!!text);
  }
  async function choose(upload: File) {
    read(true);
    try {
      const text = await readContents(upload);
      replaceText(text, upload.name);
      separate(separator(text));
    } catch (e) {
      replaceText("");
      warn(e instanceof Error ? e.message : "Unable to read the file.");
    } finally {
      if (picker.current) picker.current.value = "";
      read(false);
    }
  }
  function train() {
    replaceText(samples[kind], sampleName(kind));
    separate(kind === "stock" ? "comma" : "tab");
    line("1");
    format("plain");
    date("2026-02-28");
    name(kind === "stock" ? "Practice stock" : "Practice pairs");
    limit(kind === "stock" ? "" : "201");
  }
  function reset() {
    replaceText("");
    practice(basis?.sample ?? false);
    if (!basis) {
      name("");
      date("");
      line("1");
      limit("");
      yieldRate("");
      format("plain");
      location("");
      confirmUnit(false);
      exclude(false);
      separate("comma");
    }
  }
  function load() {
    void op.run(
      () => op.submit<Columns>("/imports/worksheets/columns", selection),
      (result) => {
        const next = { ...result.mapping };
        if (basis) {
          for (const [key, field] of Object.entries(basis.mapping)) {
            if (result.headers.includes(field)) next[key] = field;
          }
        }
        inspect(result);
        map(next);
      },
    );
  }
  function submit() {
    const body = {
      ...selection,
      label: label.trim(),
      as_of: asOf,
      numbers,
      sample,
      mapping: Object.fromEntries(Object.entries(mapping).filter(([, field]) => field)),
      previous: prior?.id ?? null,
      single_site: mapping.site ? null : site.trim(),
      unit_confirmed: !mapping.unit && unit,
      reservations_excluded: kind === "stock" && !mapping.reserved && reserved,
      assumed_yield: kind === "pairs" && !mapping.yield_percent && yieldPercent ? Number(yieldPercent) : null,
      capacity: kind === "pairs" && capacity ? Number(capacity) : null,
    };
    void op.run(
      () => op.submit<{ id: string }>("/imports/worksheets", body),
      (result) => done(result.id),
    );
  }
  const ignored = columns?.headers.filter((h) => !Object.values(mapping).includes(h));
  return (
    <form
      className="desk-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && content && !mixed) {
          if (columns) submit();
          else load();
        }
      }}
    >
      <fieldset disabled={busy} className="desk-panel desk-stack">
        <h2>{basis ? "Check a correction" : "Start with a stock or demand report"}</h2>
        <p>
          Use a UTF-8 CSV or tab-separated export from your spreadsheet. Include one planning period. Remove
          confidential and restricted data first. No supplier account or prices required.
        </p>
        {basis && (
          <p className="desk-note">
            Choose the corrected file. Review the earlier settings and date. Both versions will stay in
            history.
          </p>
        )}
        <Field label="Calculation">
          <select
            value={kind}
            disabled={!!basis || !!content || sample}
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            <option value="stock">Stock shortage by part and site</option>
            <option value="pairs">Starts needed by style and size</option>
          </select>
        </Field>
        <p>
          {kind === "stock"
            ? "One row per site and part. The demand column must exclude existing reservations. Use pieces only."
            : "One row per site, style and size. Count usable pairs. Enter yield as a whole percentage, such as 90%."}
        </p>
        <div className="desk-actions">
          {!basis && !content && !sample && (
            <button type="button" className="btn sm" onClick={train}>
              Use sample data
            </button>
          )}
          <a className="btn sm" href={fileUrl} download={sampleName(kind)}>
            Download sample
          </a>
          {(!!content || sample) && (
            <button type="button" className="btn sm" onClick={reset}>
              Clear worksheet
            </button>
          )}
        </div>
        {sample && (
          <p className="desk-note">
            Fictional sample.{" "}
            {mixed
              ? "A sample cannot replace your worksheet. Clear the worksheet to enter your own correction."
              : basis
                ? "Corrections to this sample remain fictional."
                : "Clear the worksheet before starting a separate check with your own data."}
          </p>
        )}
        {!content && (basis || !sample) && (
          <Field label="Choose spreadsheet export">
            <input
              disabled={busy}
              type="file"
              ref={picker}
              accept=".csv,.tsv,.txt"
              onChange={(e) => {
                const upload = e.currentTarget.files?.[0];
                if (upload) void choose(upload);
              }}
            />
          </Field>
        )}
        {file && (
          <p>
            <bdi>{file}</bdi> · File bytes preserved until you edit the text.
          </p>
        )}
        <Field
          label="Paste or edit rows"
          hint="Up to 10,000 records, 80 columns and 8 MB. Keep the original export to check the file hash."
        >
          <textarea
            value={content}
            dir="ltr"
            rows={5}
            spellCheck={false}
            onChange={(e) => {
              if (!content) separate(separator(e.target.value));
              replaceText(e.target.value);
            }}
          />
        </Field>
        <div className="desk-grid">
          <Field label="Separator">
            <select
              value={delimiter}
              onChange={(e) => {
                revise();
                separate(e.target.value as Separator);
              }}
            >
              <option value="comma">Comma</option>
              <option value="semicolon">Semicolon</option>
              <option value="tab">Tab</option>
            </select>
          </Field>
          <Field label="Header line" hint="Skip report titles above the column names.">
            <input
              type="number"
              min={1}
              max={25}
              required
              value={header}
              onChange={(e) => {
                revise();
                line(e.target.value);
              }}
            />
          </Field>
        </div>
      </fieldset>
      {columns && (
        <fieldset disabled={busy} className="desk-panel desk-stack">
          <h2>Check the columns</h2>
          <p>
            {columns.records} data rows · {columns.blank_rows} blank rows skipped. Check every suggested
            column before saving.
          </p>
          <div className="desk-grid">
            <Field label="Worksheet name">
              <input value={label} maxLength={160} required onChange={(e) => name(e.target.value)} />
            </Field>
            <Field label="Data as of">
              <input type="date" required value={asOf} onChange={(e) => date(e.target.value)} />
            </Field>
            <Field label="Number format" wide>
              <select value={numbers} onChange={(e) => format(e.target.value as Format)}>
                <option value="plain">1250 · digits only</option>
                <option value="period">1,250.00 · decimal point</option>
                <option value="comma">1.250,00 · decimal comma</option>
              </select>
            </Field>
            {Object.entries(fields).map(([key, text]) => (
              <Field key={key} label={text}>
                <select
                  value={mapping[key] ?? ""}
                  required={["item", "size", "demand", "on_hand"].includes(key)}
                  onChange={(e) => map({ ...mapping, [key]: e.target.value })}
                >
                  <option value="">
                    {["site", "unit", "reserved", "yield_percent"].includes(key)
                      ? "Use one value below"
                      : "Choose column"}
                  </option>
                  {columns.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
            {!mapping.site && (
              <Field label="Single site">
                <input required maxLength={120} value={site} onChange={(e) => location(e.target.value)} />
              </Field>
            )}
            {kind === "pairs" && !mapping.yield_percent && (
              <Field label="Assumed yield (%)">
                <input
                  type="number"
                  required
                  min={1}
                  max={100}
                  value={yieldPercent}
                  onChange={(e) => yieldRate(e.target.value)}
                />
              </Field>
            )}
            {kind === "pairs" && (
              <Field
                wide
                label="Available starts"
                hint="Optional. Use one shared limit for a single site and period. Leave blank if unknown."
              >
                <input
                  type="number"
                  min={0}
                  max={100000000}
                  value={capacity}
                  onChange={(e) => limit(e.target.value)}
                />
              </Field>
            )}
          </div>
          {!mapping.unit && (
            <label className="desk-check">
              <input
                type="checkbox"
                checked={unit}
                required
                onChange={(e) => confirmUnit(e.target.checked)}
              />
              All rows count individual {kind === "stock" ? "pieces" : "pairs"}.
            </label>
          )}
          {kind === "stock" && !mapping.reserved && (
            <label className="desk-check">
              <input
                type="checkbox"
                checked={reserved}
                required
                onChange={(e) => exclude(e.target.checked)}
              />
              There are no further reservations to subtract.
            </label>
          )}
          {!!ignored?.length && (
            <p className="desk-note">
              Excluded columns · <bdi>{ignored.join(", ")}</bdi>
            </p>
          )}
        </fieldset>
      )}
      <p>
        {columns
          ? "Saving records the selected values, column names, checksums and results for organization administrators. This cannot publish stock or create an order."
          : "Checking columns sends this file to ScaleCAD for parsing. No import is saved yet."}
      </p>
      {error && (
        <p role="alert" className="desk-warning">
          {error}
        </p>
      )}
      <Problem error={op.error} />
      <div className="desk-actions">
        <Save
          busy={busy}
          disabled={!content || mixed}
          label={columns ? "Save worksheet check" : "Check columns"}
        />
        <button disabled={busy} type="button" className="btn" onClick={cancel}>
          {content ? "Discard worksheet" : "Back to history"}
        </button>
      </div>
    </form>
  );
}
