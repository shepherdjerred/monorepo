import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import type {
  CashFlowNode,
  CashFlowPeriodData,
} from "@shepherdjerred/finance/server/types.ts";
import { useState, type ReactNode } from "react";

type LayoutNode = CashFlowNode & {
  readonly y: number;
  readonly h: number;
  readonly cy: number;
  readonly pct: string;
};

type SankeyLink = {
  readonly key: string;
  readonly label: string;
  readonly val: number;
  readonly pct: string;
  readonly color: string;
  readonly d: string;
};

type RibbonCoords = {
  readonly x0: number;
  readonly y0Top: number;
  readonly y0Bot: number;
  readonly x1: number;
  readonly y1Top: number;
  readonly y1Bot: number;
};

const TOP_PAD = 24;
const BOT_PAD = 12;
const USABLE_H = 232 - TOP_PAD - BOT_PAD;
const LEFT_X = 158;
const MID_X = 374;
const RIGHT_X = 564;
const NODE_W = 12;

function ribbonPath(c: RibbonCoords): string {
  const mx = ((c.x0 + c.x1) / 2).toFixed(1);
  return `M ${String(c.x0)} ${c.y0Top.toFixed(1)} C ${mx} ${c.y0Top.toFixed(1)}, ${mx} ${c.y1Top.toFixed(1)}, ${String(c.x1)} ${c.y1Top.toFixed(1)} L ${String(c.x1)} ${c.y1Bot.toFixed(1)} C ${mx} ${c.y1Bot.toFixed(1)}, ${mx} ${c.y0Bot.toFixed(1)}, ${String(c.x0)} ${c.y0Bot.toFixed(1)} Z`;
}

type ColumnLayoutSpec = {
  readonly items: readonly CashFlowNode[];
  readonly topPad: number;
  readonly usableH: number;
  readonly minH: number;
  readonly gap: number;
};

function layoutColumn(spec: ColumnLayoutSpec): LayoutNode[] {
  const totalGap = spec.gap * Math.max(0, spec.items.length - 1);
  const avail = spec.usableH - totalGap;
  const totalVal = Math.max(
    1,
    spec.items.reduce((s, it) => s + it.val, 0),
  );
  const raw = spec.items.map((it) =>
    Math.max(spec.minH, (it.val / totalVal) * avail),
  );
  const sumRaw = Math.max(
    1,
    raw.reduce((s, h) => s + h, 0),
  );
  const scale = avail / sumRaw;
  let y = spec.topPad;
  return spec.items.map((it, idx) => {
    const h = (raw[idx] ?? spec.minH) * scale;
    const node: LayoutNode = {
      ...it,
      y,
      h,
      cy: y + h / 2,
      pct: ((it.val / totalVal) * 100).toFixed(1),
    };
    y += h + spec.gap;
    return node;
  });
}

function buildSankeyLinks(
  srcNodes: readonly LayoutNode[],
  tgtNodes: readonly LayoutNode[],
  totalIn: number,
): SankeyLink[] {
  let midLeftCursor = TOP_PAD;
  const leftLinks: SankeyLink[] = srcNodes.map((s) => {
    const hMid = (s.val / totalIn) * USABLE_H;
    const link: SankeyLink = {
      key: `left-${s.id}`,
      label: `${s.label} → Total Cash Inflow`,
      val: s.val,
      pct: s.pct,
      color: s.color,
      d: ribbonPath({
        x0: LEFT_X + NODE_W,
        y0Top: s.y,
        y0Bot: s.y + s.h,
        x1: MID_X,
        y1Top: midLeftCursor,
        y1Bot: midLeftCursor + hMid,
      }),
    };
    midLeftCursor += hMid;
    return link;
  });

  let midRightCursor = TOP_PAD;
  const rightLinks: SankeyLink[] = tgtNodes.map((t) => {
    const hMid = (t.val / totalIn) * USABLE_H;
    const link: SankeyLink = {
      key: `right-${t.id}`,
      label: `Total Cash Inflow → ${t.label}`,
      val: t.val,
      pct: t.pct,
      color: t.color,
      d: ribbonPath({
        x0: MID_X + NODE_W,
        y0Top: midRightCursor,
        y0Bot: midRightCursor + hMid,
        x1: RIGHT_X,
        y1Top: t.y,
        y1Bot: t.y + t.h,
      }),
    };
    midRightCursor += hMid;
    return link;
  });

  return [...leftLinks, ...rightLinks];
}

function SankeyHeaders({
  incomeTotal,
}: {
  readonly incomeTotal: number;
}): ReactNode {
  return (
    <>
      <text
        x={LEFT_X + NODE_W}
        y={13}
        textAnchor="end"
        fontFamily="IBM Plex Mono, monospace"
        fontSize={9}
        fontWeight={600}
        fill="#8A877F"
      >
        INCOME SOURCES
      </text>
      <text
        x={MID_X + NODE_W / 2}
        y={13}
        textAnchor="middle"
        fontFamily="IBM Plex Mono, monospace"
        fontSize={9.5}
        fontWeight={600}
        fill="#181816"
      >
        INFLOW {fmtUSD(incomeTotal)}
      </text>
      <text
        x={RIGHT_X}
        y={13}
        textAnchor="start"
        fontFamily="IBM Plex Mono, monospace"
        fontSize={9}
        fontWeight={600}
        fill="#8A877F"
      >
        ALLOCATION &amp; SAVINGS
      </text>
    </>
  );
}

function SankeyNodes({
  srcNodes,
  tgtNodes,
}: {
  readonly srcNodes: readonly LayoutNode[];
  readonly tgtNodes: readonly LayoutNode[];
}): ReactNode {
  return (
    <>
      {srcNodes.map((s) => (
        <g key={s.id}>
          <rect
            x={LEFT_X}
            y={s.y}
            width={NODE_W}
            height={s.h}
            rx={2}
            fill={s.color}
          />
          <text
            x={LEFT_X - 8}
            y={s.cy - 4.5}
            textAnchor="end"
            fontFamily="Inter, sans-serif"
            fontSize={10.5}
            fontWeight={600}
            fill="#181816"
          >
            {s.label}
          </text>
          <text
            x={LEFT_X - 8}
            y={s.cy + 10.5}
            textAnchor="end"
            fontFamily="IBM Plex Mono, monospace"
            fontSize={9.5}
            fill="#62605A"
          >
            {fmtUSD(s.val)} · {s.pct}%
          </text>
        </g>
      ))}

      <rect
        x={MID_X}
        y={TOP_PAD}
        width={NODE_W}
        height={USABLE_H}
        rx={2}
        fill="#181816"
      />

      {tgtNodes.map((t) => (
        <g key={t.id}>
          <rect
            x={RIGHT_X}
            y={t.y}
            width={NODE_W}
            height={t.h}
            rx={2}
            fill={t.color}
          />
          <text
            x={RIGHT_X + NODE_W + 8}
            y={t.cy + 3.5}
            textAnchor="start"
            fontFamily="Inter, sans-serif"
            fontSize={10.5}
            fontWeight={t.isSave === true ? 700 : 500}
            fill={t.isSave === true ? "#235D43" : "#181816"}
          >
            {t.label}{" "}
            <tspan
              fontFamily="IBM Plex Mono, monospace"
              fontSize={9.8}
              fill="#62605A"
              fontWeight={500}
            >
              {fmtUSD(t.val)} ({t.pct}%)
            </tspan>
          </text>
        </g>
      ))}
    </>
  );
}

export function CashFlowSankey({
  data,
}: {
  readonly data: CashFlowPeriodData;
}): ReactNode {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);

  const srcNodes = layoutColumn({
    items: data.sources,
    topPad: TOP_PAD,
    usableH: USABLE_H,
    minH: 26,
    gap: 12,
  });
  const tgtNodes = layoutColumn({
    items: data.targets,
    topPad: TOP_PAD,
    usableH: USABLE_H,
    minH: 18,
    gap: 7,
  });
  const inflowTotal = data.sources.reduce((sum, node) => sum + node.val, 0);
  const allLinks = buildSankeyLinks(
    srcNodes,
    tgtNodes,
    Math.max(1, inflowTotal),
  );
  const hoveredLink =
    hoveredKey === null
      ? undefined
      : allLinks.find((l) => l.key === hoveredKey);

  const readoutText =
    hoveredLink === undefined
      ? `${data.label} · ${data.rate} saved (${fmtUSD(data.netSaved)})`
      : `${hoveredLink.label}: ${fmtUSD(hoveredLink.val)} (${hoveredLink.pct}%)`;

  return (
    <div className="sheet sankey-sheet">
      <div className="sheet-bar" style={{ minHeight: 34, padding: "4px 14px" }}>
        <span className="eyebrow">Income Sources → Cash Allocation</span>
        <span className="mono" style={{ fontSize: 11, color: "var(--forest)" }}>
          {readoutText}
        </span>
      </div>
      <div className="sankey-wrap">
        <svg
          className="sankey-svg"
          viewBox="0 0 880 232"
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="Interactive cash flow Sankey diagram from income sources to spending categories and net savings"
        >
          <SankeyHeaders incomeTotal={inflowTotal} />
          {allLinks.map((lk) => {
            const opacity =
              hoveredKey === null ? 0.28 : hoveredKey === lk.key ? 0.62 : 0.1;
            return (
              <path
                key={lk.key}
                className="sankey-link"
                d={lk.d}
                fill={lk.color}
                opacity={opacity}
                onMouseEnter={() => {
                  setHoveredKey(lk.key);
                }}
                onMouseLeave={() => {
                  setHoveredKey(null);
                }}
              >
                <title>{`${lk.label}: ${fmtUSD(lk.val)} (${lk.pct}%)`}</title>
              </path>
            );
          })}
          <SankeyNodes srcNodes={srcNodes} tgtNodes={tgtNodes} />
        </svg>
      </div>
    </div>
  );
}
