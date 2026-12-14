/** Each run of adjacent priced lots forms its own line. A missing point
 * breaks the curve, even when both neighboring lots have prices. */
export function priceSegments(quantities: number[], point: (q: number) => string | null): string[][] {
  const segments: string[][] = [];
  let current: string[] | null = null;
  for (const q of quantities) {
    const p = point(q);
    if (p == null) {
      current = null;
    } else {
      if (!current) {
        current = [];
        segments.push(current);
      }
      current.push(p);
    }
  }
  return segments;
}

export function pricePath(quantities: number[], point: (q: number) => string | null): string {
  return priceSegments(quantities, point).map((points) => `M${points.join(" L")}`).join(" ");
}
