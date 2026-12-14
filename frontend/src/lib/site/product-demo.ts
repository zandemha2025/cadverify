// Recorded from the same housing, material and printer throughout the tour.
// The selected process stays fixed when a lower price needs a design change.
export type QuantityView = {
  units: number;
  unitCents: number;
  buyCents: number;
  laborCents: number;
  lowCents: number;
  highCents: number;
  redesignCents?: number;
};

// USD cents per part. The generated housing fits three to a build plate.
// Each plate has its own setup. Only labor changes across the three runs.
export const printingCosts = { machine: 588, setup: 292, material: 90 } as const;

export const quantityViews: QuantityView[] = [
  { units: 100, unitCents: 1437, buyCents: 1589, laborCents: 467, lowCents: 1177, highCents: 1697 },
  { units: 1000, unitCents: 1349, buyCents: 1510, laborCents: 379, lowCents: 1096, highCents: 1603 },
  { units: 10000, unitCents: 1242, buyCents: 1414, laborCents: 272, lowCents: 994, highCents: 1491, redesignCents: 366 },
];

// Rounded from the saved housing check. record-product.mjs compares both
// measurements and cycle time with the generated part on every hosted run.
export const workshop = {
  printer: [256, 256, 256],
  housing: [95, 85, 28],
  units: 100,
  runHours: 113,
} as const;

export function availableTime(hours: number) {
  const difference = hours - workshop.runHours;
  if (difference === 0) return "The run would use all available time.";
  const remaining = Math.abs(difference);
  return "About " + remaining + (remaining === 1 ? " hour" : " hours") + (difference > 0 ? " left." : " short.");
}

export function usd(cents: number) {
  return "$" + (cents / 100).toFixed(2);
}

export function costContext(view: QuantityView) {
  if (view.redesignCents) return "Molding at " + usd(view.redesignCents) + " each requires a redesign and a switch from PLA to polypropylene.";
  return view.units === 100
    ? "At 100 parts, labor adds " + usd(view.laborCents) + " per part."
    : "With practice, the team may finish parts faster. Estimated labor falls to " + usd(view.laborCents) + " per part.";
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
