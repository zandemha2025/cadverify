import assert from "node:assert/strict";

// Independent oracle for the runner's cube.step at 12,000 units per year.
export function verifyProgramEconomics({ card, yearly, member, basis }) {
  assert.equal(card, "$85,963.20 a year");
  assert.equal(yearly, "$85,963.20");
  assert.equal(member, card);
  assert.match(basis, /· \$7\.1636 each at 12,000$/);
}

// The synthetic part was saved in steel and polymer. The two outer lots exist on only one record.
export function verifySavedPrices(rows) {
  const cells = quantity => {
    const matches = rows.filter(row => row[0] === quantity);
    assert.equal(matches.length, 1, `Expected one comparison at ${quantity} pieces`);
    return matches[0].slice(1);
  };
  assert.deepEqual(cells("100"), ["$7.2657 Binder Jetting · SS316L", "$5.193 FDM / FFF · PEEK", "-$2.0727 (-28.5%)"]);
  assert.deepEqual(cells("5,000"), ["—", "$3.9452 FDM / FFF · PEEK", "—"]);
  assert.deepEqual(cells("12,000"), ["$7.1636 Binder Jetting · SS316L", "—", "—"]);
}

export function usdDisplay(value) {
  if (!Number.isFinite(value)) return "missing cost";
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
}

export function showsRoutePrice(card, process, unitPrice) {
  return card.includes(process) && card.replace(/\s+\/unit/g, "/unit").includes(`${usdDisplay(unitPrice)}/unit`);
}
