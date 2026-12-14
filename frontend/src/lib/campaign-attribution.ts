const fields = ["utm_source", "utm_medium", "utm_campaign"] as const;
type Campaign = Partial<Record<(typeof fields)[number], string>>;

// Accept short campaign labels. Never truncate a URL, email, credential or opaque ID into a label.
function label(value: unknown): string {
  if (typeof value !== "string" || value.length > 100) return "";
  const text = value.trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(text)) return "";
  if (/(?:^|[ _-])(?:bearer|password|secret|token|session|api[-_ ]?key|cv_live|phc|phx|sk|pk|ghp)(?:[ _-]|$)/i.test(text)) return "";
  if (/[a-z0-9]{24}/i.test(text) || /^[0-9a-f-]{32,}$/i.test(text)) return "";
  return text;
}

export function campaignLabels(input: unknown): Campaign {
  const clean: Campaign = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return clean;
  for (const field of fields) {
    if (!Object.hasOwn(input, field)) continue;
    const value = label((input as Record<string, unknown>)[field]);
    if (value) clean[field] = value;
  }
  return clean;
}

export function firstCampaign(raw: string | null, search: string): Campaign {
  if (raw) {
    try {
      const first = campaignLabels(JSON.parse(raw));
      if (Object.keys(first).length) return first;
    } catch { /* A damaged entry must not block signup. */ }
  }
  const params = new URLSearchParams(search);
  const current: Campaign = {};
  for (const field of fields) {
    const values = params.getAll(field);
    if (values.length === 1) current[field] = values[0];
  }
  return campaignLabels(current);
}
