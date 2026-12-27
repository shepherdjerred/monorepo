import type { HistoricalMonth } from "@shepherdjerred/finance/server/types.ts";

export type RibbonTimeframe = "6M" | "1Y" | "YTD";
type Point = { readonly x: number; readonly y: number };

export const RIBBON_LEFT = 54;
export const RIBBON_RIGHT = 1008;
export const RIBBON_TOP_Y = 26;
export const RIBBON_MID_BOTTOM = 144;
export const RIBBON_BAR_TOP = 188;
export const RIBBON_BAR_BOTTOM = 256;

function smoothPath(pts: readonly Point[]): string {
  const first = pts[0];
  if (first === undefined) return "";
  let d = `M ${first.x.toFixed(1)} ${first.y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    if (p0 === undefined || p1 === undefined) continue;
    const mx = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${mx} ${p0.y.toFixed(1)}, ${mx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

export type RibbonGeometry = {
  readonly colW: number;
  readonly cx: (i: number) => number;
  readonly uY: (v: number) => number;
  readonly lineD: string;
  readonly areaD: string;
  readonly filteredTicks: readonly number[];
  readonly maxBar: number;
  readonly periodNwDelta: number;
  readonly selX: number;
  readonly lastM: HistoricalMonth | undefined;
};

export function computeRibbonGeometry(
  months: readonly HistoricalMonth[],
  isAD: boolean,
  selLocalIdx: number,
): RibbonGeometry {
  const n = months.length;
  const colW = (RIBBON_RIGHT - RIBBON_LEFT) / Math.max(1, n);
  const cx = (i: number) => RIBBON_LEFT + (i + 0.5) * colW;

  const upperVals = months.map((m) => (isAD ? m.assets : m.nw));
  const minU = Math.floor((Math.min(...upperVals) - 18_000) / 50_000) * 50_000;
  const maxU = Math.ceil((Math.max(...upperVals) + 22_000) / 50_000) * 50_000;
  const uY = (v: number) =>
    RIBBON_MID_BOTTOM -
    ((v - minU) / Math.max(1, maxU - minU)) *
      (RIBBON_MID_BOTTOM - RIBBON_TOP_Y);

  const pts = months.map((m, i) => ({
    x: cx(i),
    y: uY(isAD ? m.assets : m.nw),
  }));
  const lineD = smoothPath(pts);
  const firstPt = pts[0];
  const lastPt = pts.at(-1);
  const areaD =
    firstPt !== undefined && lastPt !== undefined
      ? `${lineD} L ${lastPt.x.toFixed(1)} ${String(RIBBON_MID_BOTTOM)} L ${firstPt.x.toFixed(1)} ${String(RIBBON_MID_BOTTOM)} Z`
      : "";

  const ticks: number[] = [];
  for (let v = minU; v <= maxU; v += 50_000) ticks.push(v);
  const filteredTicks =
    ticks.length > 5
      ? ticks.filter((_, idx) => idx % 2 === 0 || idx === ticks.length - 1)
      : ticks;

  const maxBar = isAD
    ? Math.max(...months.map((m) => m.debt)) * 1.15
    : Math.max(25_500, ...months.map((m) => Math.max(m.inc + m.rsu, m.exp))) *
      1.06;

  const firstM = months[0];
  const lastM = months.at(-1);
  const periodNwDelta =
    firstM !== undefined && lastM !== undefined ? lastM.nw - firstM.nw : 0;

  return {
    colW,
    cx,
    uY,
    lineD,
    areaD,
    filteredTicks,
    maxBar,
    periodNwDelta,
    selX: RIBBON_LEFT + selLocalIdx * colW,
    lastM,
  };
}
