/**
 * What the organization pays today to buy this part, on its Decision view:
 * read from the part's declared context (``buy_price``: typed here, or from a
 * catalog run's parts list), typed or cleared here, and set against making it
 * on a machine of yours. A price is the person's own figure, never a model's.
 * Changing it can invalidate a supplier approval without changing the engine's figures.
 *
 * Pure except ``saveBuyPrice`` (one PUT through the authed proxy).
 */
import { quotedDollars, unitDollars } from "../measurements.ts";
import { workspaceFetchRequired } from "../../../lib/workspace-binding.ts";
import { API_BASE } from "../../../lib/api-base.ts";

export interface BuyPrice {
  usd_each: number;
  price_usd?: number;
  per?: number;
  source: "you" | "parts_list";
  run_id?: string | null;
  updated_at?: string | null;
}

/** Legacy records can have a rounded unit price that no longer matches the original lot. */
export function purchaseBasis({ price_usd, per, usd_each }: BuyPrice) {
  if (per != null && Number.isSafeInteger(per) && per > 1 && price_usd != null && price_usd > 0
    && price_usd <= 10_000_000 && Math.abs(price_usd / per - usd_each) <= Number.EPSILON * usd_each) {
    return { price: price_usd, per };
  }
  return { price: usd_each, per: 1 };
}

/** "$1,250.00 per 100 ($12.50 each) · from your parts list" / "$12.40 each · you entered it". */
export function buyPriceText(b: BuyPrice | null | undefined): string | null {
  if (!b || !Number.isFinite(b.usd_each)) return null;
  const { price: amount, per } = purchaseBasis(b);
  const unit = per > 1 ? `per ${per.toLocaleString("en-US")} (${quotedDollars(b.usd_each)} each)` : "each";
  return `${quotedDollars(amount)} ${unit} · ${b.source === "you" ? "you entered it" : "from your parts list"}`;
}

/** Read the decimal sent by the API, including prices expressed in scientific notation. */
function decimal(value: number) {
  const [mantissa, exponent = "0"] = value.toString().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const places = fraction.length - Number(exponent);
  return {
    units: BigInt(whole + fraction + "0".repeat(Math.max(0, -places))),
    scale: BigInt("1" + "0".repeat(Math.max(0, places))),
  };
}

/** Mirror purchase_saving. Keep a matching lot intact and round only the final saving, half up. */
function annualSaving(price: BuyPrice, makeEach: number, quantity: number): string {
  const { price: amount, per } = purchaseBasis(price);
  const buy = decimal(amount);
  const make = decimal(makeEach);
  const divisor = buy.scale * BigInt(per);
  const denominator = divisor * make.scale;
  const difference = buy.units * make.scale - make.units * divisor;
  const hundred = BigInt(100);
  const cents = (difference * BigInt(quantity) * hundred + denominator / BigInt(2)) / denominator;
  return `$${(cents / hundred).toLocaleString("en-US")}.${String(cents % hundred).padStart(2, "0")}`;
}

/** The selected order's unit price only supports an annual total at that exact demand. */
export function buyCompareText(b: BuyPrice | null | undefined, make: { usd: number; machine: string; quantity: number } | null, yearly: number | null): string | null {
  if (!b || !make || !Number.isFinite(b.usd_each) || !Number.isFinite(make.usd) || b.usd_each <= 0 || make.usd < 0) return null;
  if (isTie(make.usd, b.usd_each)) return null;
  const diff = b.usd_each - make.usd;
  const lead = `Making it on your ${make.machine} at ${unitDollars(make.usd)} each`;
  if (diff >= 0) {
    const year = yearly === make.quantity && Number.isSafeInteger(yearly) && yearly > 0
      ? `, ${annualSaving(b, make.usd, yearly)} a year for ${yearly.toLocaleString("en-US")} ${yearly === 1 ? "part" : "parts"}` : "";
    return `${lead} saves ${unitDollars(diff)} each against what you pay${year}.`;
  }
  const times = make.usd / b.usd_each;
  return `${lead} costs ${times >= 1.95 ? `${times.toFixed(1)}×` : `${unitDollars(-diff)} more than`} what you pay${times >= 1.95 ? "" : " each"}: buying it is cheaper.`;
}

export type MakeOrBuy = "make" | "buy";

/** Within 2% of what you pay (or a cent): a tie, either way no saving (backend costing/decision.TIE_PCT). */
export const TIE_PCT = 2;
const TIE_MIN_USD = 0.01;

export function isTie(makeEach: number, priceEach: number): boolean {
  if (!Number.isFinite(makeEach) || !Number.isFinite(priceEach)) return false;
  const margin = Math.max(TIE_MIN_USD, (Math.abs(priceEach) * TIE_PCT) / 100);
  // Account only for subtraction noise at the boundary. At the $10M input
  // limit this is still below the smallest supported price increment.
  const noise = Number.EPSILON * Math.max(Math.abs(makeEach), Math.abs(priceEach));
  return Math.abs(makeEach - priceEach) <= margin + noise;
}

export function tieMargin(priceEach: number): string {
  return Math.abs(priceEach) * TIE_PCT / 100 < TIE_MIN_USD ? "one cent" : `${TIE_PCT}%`;
}

/**
 * Making it on your machine against what you pay today, by the run's own rule
 * (catalog_run_service.make_or_buy_pick, decision.prefer_in_house): make when
 * your machine costs less; a lower price paid today is never made in-house; a
 * tie (within 2%) is either way with no saving, and the part stays bought.
 */
export function makeOrBuy(make: { usd: number; low?: number | null } | null, priceEach: number | null | undefined): MakeOrBuy | null {
  if (!make || priceEach == null || !Number.isFinite(priceEach) || priceEach <= 0 || !Number.isFinite(make.usd)) return null;
  if (isTie(make.usd, priceEach)) return "buy";
  return make.usd < priceEach ? "make" : "buy";
}

/** Why ScaleCAD's pick is to keep buying: what you pay is lower, or the two are a tie. */
export function keepBuyingWhy(make: { usd: number; low?: number | null; high?: number | null; machine: string }, priceEach: number): string {
  if (isTie(make.usd, priceEach)) {
    const margin = tieMargin(priceEach);
    return `Either: no saving. Making it on your ${make.machine} costs ${unitDollars(make.usd)} each, within ${margin} of what you pay today (${quotedDollars(priceEach)}), so it stays bought.`;
  }
  const range = make.low != null && make.high != null ? `, ${unitDollars(make.low)}–${unitDollars(make.high)}` : "";
  return `What you pay today, ${quotedDollars(priceEach)} each, is below making it on your ${make.machine} (${unitDollars(make.usd)} each${range}).`;
}

/** Read a typed price: "$1,250", "12.40", with a "per" count. Null for nothing typed; an error string when it can't be read. */
export function readTypedPrice(price: string, per: string): { price_usd: number; per: number } | null | string {
  const text = price.trim();
  if (!text) return null;
  const amount = text.replace(/^(?:\$|USD)|USD$/i, "").trim();
  // A bare 12,400 could mean 12.4 or 12400. Only strip commas after checking US grouping.
  const grouped = (amount !== text || amount.includes(".")) && /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d{1,4})?$/.test(amount);
  const plain = grouped ? amount.replaceAll(",", "") : amount;
  const v = Number(plain);
  if (!/^\d+(?:\.\d{1,4})?$/.test(plain) || v <= 0 || v > 10_000_000) {
    return "Enter a positive price in US dollars like 12.40. Use up to four decimal places and no commas. The maximum is $10,000,000.";
  }
  const parts = per.trim() || "1";
  const n = Number(parts);
  if (!/^\d+$/.test(parts) || n < 1 || n > 10_000_000) return "Enter how many parts the price buys. Use digits only, from 1 to 10000000.";
  if (v / n < 0.000001) return "Check the price and part count. The smallest price we can save is $0.000001 per part.";
  return { price_usd: v, per: n };
}

/** Save (or clear, with null) the part's current price. Answers the stored price, or null when cleared. */
export async function saveBuyPrice(meshHash: string, value: { price_usd: number; per: number } | null): Promise<BuyPrice | null> {
  const res = await workspaceFetchRequired(`${API_BASE}/part-context/${encodeURIComponent(meshHash)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ buy_price: value }),
  });
  const body = (await res.json().catch(() => null)) as { buy_price?: BuyPrice; detail?: unknown } | null;
  if (!res.ok) throw new Error(typeof body?.detail === "string" ? body.detail : "The price wasn’t saved.");
  return body?.buy_price ?? null;
}
