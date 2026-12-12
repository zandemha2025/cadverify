import * as Sentry from "@sentry/nextjs";
import { filterSentryEvent } from "@/lib/sentry-scrub";
import { trackingFreePath } from "@/lib/privacy-choices";
import { inEnabledDocument } from "@/lib/processors";

const permitted = () => inEnabledDocument() && !trackingFreePath(location.pathname);
if (permitted() && process.env.NEXT_PUBLIC_SENTRY_DSN) Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN || "",
  tracesSampleRate: 0.1,
  replaysSessionSampleRate: 0,
  // CAD and auth screens are sensitive. Session replay stays disabled until a
  // separately reviewed masking/data-processing design is approved.
  replaysOnErrorSampleRate: 0,
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || "dev",
  environment: "commercial",
  sendDefaultPii: false,
  beforeSend: (event) => permitted() ? filterSentryEvent(event) : null,
  beforeSendTransaction: (event) => permitted() ? filterSentryEvent(event) : null,
  beforeBreadcrumb: () => null,
  enabled: !!process.env.NEXT_PUBLIC_SENTRY_DSN,
});
