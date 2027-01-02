import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { buildLiveMapUrl } from "@shepherdjerred/storm-stats/shared/format/format.ts";

const TIER_ROMAN: Readonly<Record<number, string>> = {
  0: "0",
  1: "I",
  2: "II",
  3: "III",
  4: "IV",
  5: "V",
};

export function formatShardTier(tier: number): string {
  const numeral = TIER_ROMAN[Math.round(tier)];
  return numeral === undefined
    ? `Tier ${String(Math.round(tier))}`
    : `Tier ${numeral}`;
}

export function computeWinRate(wins: number, matches: number): number {
  return matches <= 0 ? 0 : (wins / matches) * 100;
}

export function KpiCard({
  label,
  value,
  detail,
  icon,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly detail: ReactNode;
  readonly icon: ReactNode;
}) {
  return (
    <div className="kpi-card">
      <div className="kpi-label">
        <span>{label}</span>
        {icon}
      </div>
      <div className="kpi-value">{value}</div>
      <div className="kpi-detail">{detail}</div>
    </div>
  );
}

export function ProgressBar({ ratio }: { readonly ratio: number }) {
  const clamped = Math.min(100, Math.max(0, ratio * 100));
  return (
    <div className="progress-bar-track" aria-hidden="true">
      <div
        className="progress-bar-fill"
        style={{ inlineSize: `${clamped.toFixed(1)}%` }}
      />
    </div>
  );
}

export function LiveMapLink({
  world,
  x,
  z,
  targetName,
}: {
  readonly world: string;
  readonly x: number;
  readonly z: number;
  readonly targetName: string;
}) {
  return (
    <a
      href={buildLiveMapUrl(world, x, z)}
      target="_blank"
      rel="noopener noreferrer"
      className="livemap-link"
      aria-label={`View ${targetName} on LiveMap`}
    >
      <span>LiveMap</span>
      <ExternalLink size={12} aria-hidden="true" />
    </a>
  );
}
