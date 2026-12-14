export type ChallengePhase = "loading" | "ready" | "failed" | "expired";
type Options = { siteKey: string; nonce?: string; theme: "dark" | "light" };
type Turnstile = {
  render(container: HTMLElement, options: {
    sitekey: string;
    theme: Options["theme"];
    size: "compact" | "flexible";
    callback: (token: string) => void;
    "expired-callback": () => void;
    "timeout-callback": () => void;
    "error-callback": () => void;
  }): string | undefined;
  remove(id: string): void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

// Share a pending load across form changes. A failed script must be retriable at the same URL.
let loading: Promise<Turnstile> | undefined;
function load(nonce?: string) {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    if (nonce) script.nonce = nonce;
    function fail() {
      clearTimeout(timer);
      script.remove();
      reject(new Error("Security check unavailable"));
    }
    const timer = setTimeout(fail, 15_000);
    script.onerror = fail;
    script.onload = () => {
      if (!window.turnstile) return fail();
      clearTimeout(timer);
      resolve(window.turnstile);
    };
    document.head.append(script);
  }).finally(() => { loading = undefined; });
  return loading;
}

export function mountTurnstile(
  container: HTMLElement,
  { siteKey, nonce, theme }: Options,
  report: (token: string | null, phase: ChallengePhase) => void,
) {
  let live = true;
  let remove: (() => void) | undefined;
  function stop(phase: "failed" | "expired") {
    if (!live) return;
    live = false;
    report(null, phase);
  }
  report(null, "loading");
  void load(nonce).then((api) => {
    if (!live) return;
    report(null, "ready");
    const id = api.render(container, {
      sitekey: siteKey,
      theme,
      size: container.clientWidth < 300 ? "compact" : "flexible",
      callback: (token) => { if (live) report(token, "ready"); },
      "expired-callback": () => stop("expired"),
      "timeout-callback": () => stop("expired"),
      "error-callback": () => stop("failed"),
    });
    if (!id) return stop("failed");
    remove = () => api.remove(id);
  }).catch(() => stop("failed"));
  return () => {
    live = false;
    remove?.();
  };
}
