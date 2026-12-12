export const title = "Who can open a supplier package?"
export const state = v => v.unsafe ? "Released without review" :
  !v.ready ? "Draft · rebuild required" : v.current ?
  (v.link ? "Approved · link available" : "Approved · no link") :
  (v.link ? "Review changed · link blocked" : "Review changed · export blocked")
export const step = (a, from, to) => ({ReviewChanges: to.current ? "Review now current" : "Review lapses",
  Share:"Create link",Revoke:"Revoke link",ReadLink:"Read supplier copy",Download:"Download ZIP"})[a] ?? a
export const group = v => v.unsafe ? "failure" : v.ready && v.current ? "ready" : "held"
export const colors = {failure:"pink",ready:"teal",held:"orange"}
