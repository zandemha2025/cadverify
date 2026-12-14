/** Keep live-only credentials out of source, logs and default test runs. */
export function liveAccount(name, env = process.env) {
  function required(key) {
    const value = env[key];
    if (typeof value !== "string" || !value.trim()) {
      throw new Error("Set " + key + " before running live checks.");
    }
    return value;
  }
  return { email: required(name + "_EMAIL"), pass: required(name + "_PASS") };
}
