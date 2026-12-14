import type { workVolume } from "@/lib/work-volume";

type Point = [number, number];
const point = ([x, y]: Point) => x.toFixed(2) + "," + y.toFixed(2);
const points = (face: Point[]) => face.map(point).join(" ");
const line = (a: Point, b: Point) => "M" + point(a) + "L" + point(b);

/** The enlarged CAD view is separate. The solid box shows the part's outside dimensions. */
export function WorkVolume({ machine: m, bounds: p }: ReturnType<typeof workVolume>) {
  return (
    <g strokeLinejoin="round" fill="none">
      <polygon points={points([m.o, m.x, m.xy, m.y])} fill="#dce3ea" />
      <path d={[line(m.o, m.x), line(m.o, m.y), line(m.o, m.z)].join(" ")}
        stroke="#8995a1" strokeWidth="1.6" strokeDasharray="6 6" />
      <polygon points={points(p.left)} fill="#19212b" />
      <polygon points={points(p.right)} fill="#35404c" />
      <polygon points={points(p.top)} fill="#657383" />
      <path d={[line(m.x, m.xy), line(m.y, m.xy), line(m.x, m.xz), line(m.y, m.yz), line(m.xy, m.xyz),
        line(m.z, m.xz), line(m.z, m.yz), line(m.xz, m.xyz), line(m.yz, m.xyz)].join(" ")}
        stroke="#57636e" strokeWidth="2" />
      <line x1={(p.z[0] + p.xyz[0]) / 2} y1={(p.z[1] + p.xyz[1]) / 2}
        x2="578" y2="309" stroke="#141414" strokeWidth="1.7" strokeDasharray="4 5" />
      <circle cx="661" cy="226" r="118" stroke="#657383" strokeOpacity=".6" strokeWidth="1.6" />
    </g>
  );
}
