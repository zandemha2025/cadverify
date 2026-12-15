export function usdDisplay(value) {
  if (!Number.isFinite(value)) return "missing cost";
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
}

export function showsRoutePrice(card, process, unitPrice) {
  return card.includes(process) && card.replace(/\s+\/unit/g, "/unit").includes(`${usdDisplay(unitPrice)}/unit`);
}
