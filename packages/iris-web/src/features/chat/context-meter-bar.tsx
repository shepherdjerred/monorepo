export type ContextMeterSnapshot = {
  readonly estimatedTokens: number;
  readonly projectedInputTokens?: number;
  readonly contextWindow: number;
  readonly xlThresholdTokens?: number | null;
  readonly xlInputMultiplier?: number | null;
  readonly xlOutputMultiplier?: number | null;
  readonly autoCompactAtTokens?: number | null;
};

function formatTokenShort(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k`;
  return String(tokens);
}

function resolveMeterTone(
  xl: number | null,
  active: number,
  pct: number,
): "normal" | "warn" | "danger" {
  if (xl === null) return "normal";
  if (active > xl) return "danger";
  return pct >= 72 ? "warn" : "normal";
}

function formatMeterNote(
  xl: number | null,
  inMult: number | null | undefined,
  outMult: number | null | undefined,
): string {
  if (xl === null) return "Flat pricing";
  return `${String(inMult ?? 2)}×/${String(outMult ?? 1.5)}× XL above ${formatTokenShort(xl)}`;
}

export function ContextMeterBar({
  inspectData,
}: {
  readonly inspectData: ContextMeterSnapshot | undefined;
}) {
  const estimated = inspectData?.estimatedTokens ?? 0;
  const xl = inspectData?.xlThresholdTokens ?? null;
  const active =
    xl === null ? estimated : (inspectData?.projectedInputTokens ?? estimated);
  const denom = xl ?? inspectData?.contextWindow ?? 200_000;
  const pct = Math.round((active / Math.max(1, denom)) * 100);
  const fillPct = Math.min(100, pct);
  const tone = resolveMeterTone(xl, active, pct);
  const rightNote = formatMeterNote(
    xl,
    inspectData?.xlInputMultiplier,
    inspectData?.xlOutputMultiplier,
  );

  return (
    <div className="iris-context-meter">
      <div className="iris-ui-row" style={{ justifyContent: "space-between" }}>
        <span className="iris-message-meta">
          <strong>~{formatTokenShort(active)}</strong> /{" "}
          {formatTokenShort(denom)} {xl === null ? "tokens" : "std tier"} (
          {String(pct)}%)
        </span>
        <span className="iris-message-meta">{rightNote}</span>
      </div>
      <div className="iris-context-bar" aria-hidden="true">
        <div
          className="iris-context-bar-fill"
          data-tone={tone}
          style={{ width: `${String(fillPct)}%` }}
        />
      </div>
    </div>
  );
}
