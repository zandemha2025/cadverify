export const title = "When can a supplier open an anonymous link?"
export const state = v => v.unsafe ? "Unauthorized release" :
  v.pending ? (v.current ? "Preparing ZIP" : "Review lapsed during preparation") :
  v.protected ? "Named access required" :
  v.retired && v.link ? "Old link reappears" : v.retired ? "Old link closed" : !v.ready ? "Draft · rebuild required" : v.current ?
  (v.link ? "Approved · link available" : "Approved · no link") :
  (v.link ? "Review changed · link blocked" : "Review changed · export blocked")
export const step = (a, from, to) => ({ReviewChanges: to.current ? "Review now current" : "Review lapses",
  Share:"Create link",Revoke:"Revoke link",ReadLink:"Read supplier copy",StartArchive:"Prepare buyer ZIP",
  FinishArchive:to.unsafe ? "Skip final review" : "Release ZIP after review",WithholdArchive:"Withhold ZIP",
  Protect:"Protect program",RollBack:"Remove program rule"})[a] ?? a
export const group = v => v.unsafe ? "failure" : v.ready && v.current && !v.protected && !v.retired ? "ready" : "held"
export const colors = {failure:"pink",ready:"teal",held:"orange"}
