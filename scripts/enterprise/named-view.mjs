export const title = "When can the named recipient receive the request?"
export const state = (v) => v.unsafe ? "Unauthorized transfer" :
  v.mode === "other" ? "New invitation active" :
  v.mode === "revoked" ? "Original revoked" :
  v.mode === "superseded" ? "Replaced" :
  v.mode === "closed" ? "Reply closed" :
  v.mode === "active" ? (v.pending === "idle" ? "Invitation open" : "Preparing file") :
  v.pending === "idle" ? "Invitation blocked" : "Expired during preparation"
export const step = (a, _from, to) => ({
  Fresh: "Issue after revocation",
  Renew: to.unsafe ? "Reopen alongside a newer request" : "Replace with approval",
  Close: to.unsafe ? "Close the wrong bid" : "Decline or withdraw the reviewed bid",
  Replay: to.unsafe ? "Accept a different command" : "Recover the original receipt",
  Immediate: to.unsafe ? "Open a forwarded request" : "Read or reply with permission",
  Start: to.unsafe ? "Request a forwarded file" : "Request an allowed file",
  Lapse: to.pending === "idle" ? "Access ends" : "Time runs out",
  Finish: to.unsafe ? "Skip the final check" : "Release file after final check",
  Refuse: "Withhold file",
  Closed: "Access stays blocked"
})[a] ?? a
export const group = v => v.unsafe ? "failure" : v.mode === "active" ? "allowed" : "held"
export const colors = {failure:"pink",allowed:"teal",held:"orange"}
