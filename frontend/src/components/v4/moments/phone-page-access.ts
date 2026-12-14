export function phonePageAccess(reply: unknown): "ready" | "phone" | "phone-unavailable" | "failed" {
  if (!reply || typeof reply !== "object" || !("phone_verification_required" in reply)) return "failed";
  if (reply.phone_verification_required === false) return "ready";
  if (reply.phone_verification_required !== true || !("phone_verification_available" in reply)) return "failed";
  if (typeof reply.phone_verification_available !== "boolean") return "failed";
  return reply.phone_verification_available ? "phone" : "phone-unavailable";
}
