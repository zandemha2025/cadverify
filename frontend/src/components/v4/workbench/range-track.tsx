import { cx } from "../ui";
import { rangePosition } from "./derive";
import { money } from "./words";

type Props = {
  low: number;
  high: number;
  price: number;
  verified?: boolean;
  inset?: boolean;
};

export function RangeTrack({ low, high, price, verified, inset }: Props) {
  const left = rangePosition(low, high, price);
  return (
    <>
      <div className={cx("bandl num", inset && "gbandl")}>
        <span>{money(low)}</span>
        <span>{money(high)}</span>
      </div>
      <div className={cx("band", inset && "gband", verified && "val")} role="img"
        aria-label={`Range ${money(low)} to ${money(high)}, estimate ${money(price)}`}>
        {left && <i style={{ left }} />}
      </div>
      {(price < low || price > high) && <p>The estimate falls outside this range.</p>}
    </>
  );
}
