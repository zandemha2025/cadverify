interface PressureInput {
  rated_pressure_bar: number;
  material_grade: string;
  units: "mm" | "inch" | null;
}

export function validPressure(rated: string): boolean {
  const pressure = Number(rated);
  return /^(?:[0-9]+\.?[0-9]*|\.[0-9]+)$/.test(rated.trim()) && pressure > 0 && pressure <= 1000;
}

export function pressureInput(rated: string, grade: string, stl: boolean, units: string): PressureInput | null {
  if (!validPressure(rated) || !grade.trim()) return null;
  const source = units === "mm" || units === "inch" ? units : null;
  if (stl && !source) return null;
  return { rated_pressure_bar: Number(rated), material_grade: grade.trim(), units: stl ? source : null };
}

export interface PressureResult {
  heading: string;
  message: string;
  gaps?: string[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

export function readPressureScreen(body: unknown, key: string, expected: PressureInput): PressureResult | null {
  if (!record(body) || body.mesh_hash !== key || body.review_status !== "unreviewed") return null;
  const { inputs, issue } = body;
  if (!record(inputs) || inputs.material_grade !== expected.material_grade ||
      inputs.rated_pressure_bar !== expected.rated_pressure_bar || inputs.units !== expected.units) return null;
  if (!record(issue) || typeof issue.message !== "string" || !issue.message.trim()) return null;
  if (issue.code !== "PRESSURE_SCREEN_UNAVAILABLE" || issue.required_value != null || body.referral_required !== true) return null;
  if (!Array.isArray(body.review_gaps) || !body.review_gaps.length ||
      !body.review_gaps.every(key => typeof key === "string" && /^[a-z_]{1,60}$/.test(key))) return null;
  const wall = issue.measured_value;
  if (wall != null && (typeof wall !== "number" || !Number.isFinite(wall) || wall <= 0 || issue.measurement_unit !== "mm")) return null;
  // Historical responses may still contain a threshold in their text. Keep only geometry and review gaps.
  const geometry = wall == null ? "No reliable measurement." : "Estimated minimum wall from the mesh · " +
    wall.toLocaleString("en-US", { maximumSignificantDigits: 5 }) + " mm.";
  return {
    heading: "Specialist review required",
    message: geometry + " This trial is unreviewed. It provides no service limit or approval.",
    gaps: body.review_gaps.map(k => k.replaceAll("_", " ")),
  };
}
