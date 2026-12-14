// Recorded from the same housing, material and printer throughout the tour.
// The selected process stays fixed when a lower price needs a design change.
export type QuantityView = {
  units: number;
  unitCents: number;
  buyCents: number;
  redesignCents?: number;
};

export const quantityViews: QuantityView[] = [
  { units: 100, unitCents: 1437, buyCents: 1589 },
  { units: 1000, unitCents: 1349, buyCents: 1510 },
  { units: 10000, unitCents: 1242, buyCents: 1414, redesignCents: 366 },
];

export function usd(cents: number) {
  return "$" + (cents / 100).toFixed(2);
}

export function costContext(view: QuantityView) {
  if (view.redesignCents) return "Molding could cost " + usd(view.redesignCents) + " each, but requires a redesign.";
  return "The order spreads the setup cost across " + view.units.toLocaleString("en-US") + " parts.";
}

export function turn(frame: number, steps: number) {
  return ((frame + steps) % 36 + 36) % 36;
}

export function framePosition(frame: number) {
  return (frame % 6) * 20 + "% " + Math.floor(frame / 6) * 20 + "%";
}

export function dragToFrame(start: number, deltaX: number, width: number) {
  if (!Number.isFinite(deltaX) || width <= 0) return start;
  return turn(start, -Math.round(deltaX * 36 / width));
}
