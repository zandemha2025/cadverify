export const title = "Who can authorize a controlled release?"
const evidence = new Set(["missing", "replaced", "newHold"])
export const state = v => v.unsafe ? "Unauthorized action" :
  evidence.has(v.mode) ? "Quality evidence changed" :
  v.mode !== "current" ? "Authority ended" :
  Object.values(v.signed).includes("vacant") ? "Reviews pending" : "Three independent approvals"
export const step = (a, from, to) => ({
  Approve: to.unsafe ? "Allow a conflicted reviewer" : "Record independent review",
  Release: to.unsafe ? "Skip release check" : "Recheck before release",
  Lapse: evidence.has(to.mode) ? "Certificate or inspection changes" : "Approval or authority lapses",
  Held: "Withhold release"
})[a] ?? a
export const group = v => v.unsafe ? "failure" : v.mode === "current" ? "review" : "held"
export const colors = {failure:"pink",review:"teal",held:"orange"}
