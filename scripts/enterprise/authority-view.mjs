export const title = "Who can authorize a controlled release?"
const evidence = new Set(["missing", "replaced", "newHold"])
export const state = v => v.unsafe ? "Unauthorized action" :
  v.mode === "withdrawn" ? "New reviews required" :
  v.mode === "practice" ? "Practice inspection held" :
  v.mode === "excluded" ? "No eligible estimate" :
  v.mode === "deviationExpired" ? "Inspection exception expired" :
  v.mode === "importRevoked" ? "Inspection reviewer removed" :
  v.mode === "replacementGrant" ? "New assignment, old inspection" :
  evidence.has(v.mode) ? "Quality evidence changed" :
  v.mode !== "current" ? "Authority ended" :
  Object.values(v.signed).includes("vacant") ? "Reviews pending" : "Three independent approvals"
export const step = (a, from, to) => ({
  Change: to.unsafe ? "Accept an old form" : "Change the reviewed seat",
  Approve: to.unsafe ? "Allow a conflicted reviewer" : "Record independent review",
  Release: to.unsafe ? "Skip release check" : "Recheck before release",
  ExpireDeviation: "Reach the inspection exception deadline",
  Regrant: "Reassign the same person without a new review",
  Lapse: to.mode === "importRevoked" ? "Revoke inspection assignment" :
    evidence.has(to.mode) ? "Certificate or inspection changes" : "Approval or authority lapses",
  LeaveSandbox: "Disable the local sandbox [lot uses practice data]",
  Held: "Withhold release"
})[a] ?? a
export const group = v => v.unsafe ? "failure" : v.mode === "current" ? "review" : "held"
export const colors = {failure:"pink",review:"teal",held:"orange"}
