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
  const { message, code, measured_value: wall, required_value: required } = issue;
  if (code === "PRESSURE_SCREEN_UNAVAILABLE") return { heading: "Screen unavailable", message };
  if (code === "PRESSURE_SCREEN_MARGIN_UNRESOLVED") return { heading: "Margin unresolved", message };
  if (typeof wall !== "number" || !Number.isFinite(wall) || wall <= 0 ||
      typeof required !== "number" || !Number.isFinite(required) || required <= 0) return null;
  if (code === "PRESSURE_SCREEN_FAIL" && wall < required) return { heading: "Measured below estimate", message };
  if (code === "PRESSURE_SCREEN_PASS" && wall > required) return { heading: "Measured above estimate", message };
  return null;
}
