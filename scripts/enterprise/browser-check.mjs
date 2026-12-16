/** Keep a failed assertion in the evidence even when the journey stops here. */
export function recordCheck(checks, name, result) {
  const passed = Boolean(result) && typeof result !== "function" && typeof result.then !== "function";
  checks.push([name, passed]);
  if (!passed) throw new Error(name);
}
