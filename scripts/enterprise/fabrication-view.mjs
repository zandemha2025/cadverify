export const title = "Which fabrication bid can support a price?"
const problems = {
  grade: "Quoted before grade confirmed",
  scope: "Quoted another scope",
  manifest: "Quoted another request",
  material: "Quoted material alone",
  amount: "Accepted a wrong sum",
  operations: "Changed the operation split",
  stale: "Used a superseded offer",
}
export const state = (v) => {
  if (v.fault !== "none") return problems[v.fault]
  if (v.request === "legacy") return "History only"
  if (v.bid === "none") return v.request === "replacement" ? "Replacement issued" : "Graded request"
  if (v.draft !== "none") return v.draft === v.bid ? "Ready for review" : "Earlier draft on hold"
  if (v.source === v.bid) return "Reviewed price"
  if (v.source !== "none") return "Earlier price on hold"
  return v.bid === "corrected" ? "Corrected bid" : "Complete bid"
}
export const step = (action, from, to) => ({
  Submit: to.bid === "corrected" ? "Correct the bid" : "Quote the assembly",
  Prepare: "Compare each operation",
  Review: "Approve the staged price",
  UsePrice: "Use the reviewed price",
  Replace: "Issue a replacement",
  Discard: "Drop the draft",
  ReadHistory: "Read existing records",
})[action] ?? action
export const group = (v) => v.fault !== "none" ? "failed"
  : v.source !== "none" && v.source === v.bid ? "accepted" : "pending"
export const colors = { failed: "pink", accepted: "teal", pending: "orange" }
