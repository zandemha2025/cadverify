export const title = "When can a supplier receive the package?"
export const state = v => v.unsafe ? "Released without review" :
  !v.ready ? "Draft · rebuild required" : v.pending ?
    (v.current && v.terms ? "Preparing files" : "Preparing files · review changed") :
    !v.current || !v.terms ? (v.link ? "Link on hold" : "Export on hold") :
    (v.link ? "Approved · link available" : "Approved · no link")
export const step = (a, from, to) => ({
  ReviewChanges: to.current ? "Review current" : "Review lapses",
  TermsChange: to.terms ? "Terms match" : "Supplier terms change",
  Share: "Create link", Revoke: "Revoke link", ReadLink: "Read supplier copy",
  StartArchive: "Request files", FinishArchive: "Deliver files", WithholdArchive: "Withhold files",
})[a] ?? a
export const group = v => v.unsafe ? "failure" : v.ready && v.current && v.terms ? "ready" : "held"
export const colors = { failure: "pink", ready: "teal", held: "orange" }
