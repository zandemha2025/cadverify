type Configuration = Readonly<Record<string, string | undefined>>;

/** Server runtime policy. Keep the accepted values in sync with tenant_processors.py. */
export function allowDestinations(env: Configuration) {
  const restriction = (env.ENTERPRISE_RESTRICTED ?? "").trim().toLowerCase();
  const processors = (env.ENTERPRISE_PROCESSORS ?? "on").trim().toLowerCase();
  return ["", "0", "false", "off", "no"].includes(restriction) && ["1", "on", "true", "yes"].includes(processors);
}

export function allowForSession(deployment: boolean, signedIn: boolean, authorized: boolean | undefined) {
  return deployment && (!signedIn || authorized === true);
}

export function inEnabledDocument() {
  return typeof document !== "undefined" && document.documentElement.dataset.processors === "on";
}

const DISABLED = "scalecad:processors-disabled";

export function watchDocumentPolicy(changed: () => void) {
  window.addEventListener(DISABLED, changed);
  return () => window.removeEventListener(DISABLED, changed);
}

// Only a fresh server-rendered document may enable tools. A restriction takes
// effect before the next SDK callback, without changing the visitor's choices.
export function restrictDocument() {
  if (!inEnabledDocument()) return;
  document.documentElement.dataset.processors = "off";
  window.dispatchEvent(new Event(DISABLED));
}
