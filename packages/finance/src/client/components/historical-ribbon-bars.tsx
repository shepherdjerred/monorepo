import type { HistoricalMonth } from "@shepherdjerred/finance/server/types.ts";
import type { ReactNode } from "react";
import {
  RIBBON_BAR_BOTTOM,
  RIBBON_BAR_TOP,
  RIBBON_LEFT,
} from "./historical-ribbon-geometry.ts";

function EventPin({
  x,
  pin,
}: {
  readonly x: number;
  readonly pin: string;
}): ReactNode {
  const pillW = Math.min(62, Math.max(40, pin.length * 5.2 + 12));
  return (
    <>
      <line x1={x} y1={175} x2={x} y2={185} stroke="#E5BA88" strokeWidth={1} />
      <rect
        x={x - pillW / 2}
        y={159}
        width={pillW}
        height={16}
        rx={3}
        fill="#FDF5EB"
        stroke="#E5BA88"
        strokeWidth={1}
      />
      <text
        x={x}
        y={170}
        textAnchor="middle"
        fontFamily="IBM Plex Mono, monospace"
        fontSize={8.2}
        fontWeight={600}
        fill="#B45309"
      >
        {pin}
      </text>
    </>
  );
}

export function RibbonBars({
  months,
  isAD,
  colW,
  maxBar,
}: {
  readonly months: readonly HistoricalMonth[];
  readonly isAD: boolean;
  readonly colW: number;
  readonly maxBar: number;
}): ReactNode {
  const n = months.length;
  const barH = (v: number) =>
    Math.max(
      2,
      (Math.max(0, v) / Math.max(1, maxBar)) *
        (RIBBON_BAR_BOTTOM - RIBBON_BAR_TOP),
    );

  return (
    <>
      {months.map((m, i) => {
        const x = RIBBON_LEFT + (i + 0.5) * colW;
        if (isAD) {
          const bW = n === 6 ? 22 : 16;
          const debtH = barH(m.debt);
          return (
            <g key={m.id}>
              <rect
                x={x - bW / 2}
                y={RIBBON_BAR_BOTTOM - debtH}
                width={bW}
                height={debtH}
                rx={1.5}
                fill="#9E4735"
                opacity={0.82}
              />
              {m.pin !== null && <EventPin x={x} pin={m.pin} />}
            </g>
          );
        }

        const bW = n === 6 ? 20 : 14;
        const gap = 3;
        const inX = x - bW - gap / 2;
        const outX = x + gap / 2;
        const baseInH = barH(m.inc);
        const totInH = barH(m.inc + m.rsu);
        const rsuH = Math.max(0, totInH - baseInH);
        const baseExp = m.pin === "Tax Filing" ? m.exp - 4500 : m.exp;
        const baseOutH = barH(baseExp);
        const totOutH = barH(m.exp);
        const taxH = Math.max(0, totOutH - baseOutH);

        return (
          <g key={m.id}>
            <rect
              x={inX}
              y={RIBBON_BAR_BOTTOM - baseInH}
              width={bW}
              height={baseInH}
              rx={1.5}
              fill="#235D43"
            />
            {rsuH > 0.5 && (
              <rect
                x={inX}
                y={RIBBON_BAR_BOTTOM - totInH}
                width={bW}
                height={rsuH}
                rx={1.5}
                fill="#538E72"
              />
            )}
            <rect
              x={outX}
              y={RIBBON_BAR_BOTTOM - baseOutH}
              width={bW}
              height={baseOutH}
              rx={1.5}
              fill="#9E4735"
            />
            {taxH > 0.5 && (
              <rect
                x={outX}
                y={RIBBON_BAR_BOTTOM - totOutH}
                width={bW}
                height={taxH}
                rx={1.5}
                fill="#B45309"
              />
            )}
            {m.pin !== null && <EventPin x={x} pin={m.pin} />}
          </g>
        );
      })}
    </>
  );
}
