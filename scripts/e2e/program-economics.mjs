import assert from "node:assert/strict";

// Independent oracle for the runner's cube.step at 12,000 units per year.
export function verifyProgramEconomics({ card, yearly, member, basis }) {
  assert.equal(card, "$85,963.20 a year");
  assert.equal(yearly, "$85,963.20");
  assert.equal(member, card);
  assert.match(basis, /· \$7\.1636 each at 12,000$/);
}
