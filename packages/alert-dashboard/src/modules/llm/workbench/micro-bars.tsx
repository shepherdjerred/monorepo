/**
 * Five-pixel bars under a figure in a table row. The figure beside each bar
 * says the same thing in text, so the bar itself is hidden from readers.
 */
import type { CSSProperties, ReactNode } from "react";

import { formatRatio, formatTokens } from "./format.ts";
import { providerColor } from "./providers.ts";

function providerFill(provider: string): CSSProperties {
  const { light, dark } = providerColor(provider);
  return { background: `light-dark(${light}, ${dark})` };
}

function percent(value: number, max: number): string {
  const share = max <= 0 ? 0 : (value / max) * 100;
  return `${Math.min(100, Math.max(0, share)).toFixed(1)}%`;
}

function MicroCell({
  figure,
  aside,
  children,
}: {
  readonly figure: ReactNode;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="llm-micro">
      <div className="llm-micro-top">
        <span>{figure}</span>
        {aside === undefined ? null : (
          <span className="llm-micro-aside">{aside}</span>
        )}
      </div>
      <div className="llm-micro-track" aria-hidden="true">
        {children}
      </div>
    </div>
  );
}

/** Prompt and output tokens, with the cached share of the prompt filled. */
export function TokenCacheBar({
  tokens,
  hitRate,
}: {
  readonly tokens: number;
  readonly hitRate: number | null;
}): React.JSX.Element {
  return (
    <MicroCell
      figure={formatTokens(tokens)}
      aside={
        hitRate === null ? (
          "no input"
        ) : (
          <>
            {formatRatio(hitRate)}
            <span className="llm-micro-word"> cached</span>
          </>
        )
      }
    >
      {hitRate === null ? null : (
        <>
          <span data-part="cached" style={{ width: percent(hitRate, 1) }} />
          <span
            data-part="uncached"
            style={{ width: percent(1 - hitRate, 1) }}
          />
        </>
      )}
    </MicroCell>
  );
}

/** A figure as a share of the largest in its column. */
export function ShareBar({
  value,
  max,
  figure,
  aside,
  provider,
}: {
  readonly value: number | null;
  readonly max: number;
  readonly figure: ReactNode;
  readonly aside?: ReactNode;
  /** Colours the bar as this provider. */
  readonly provider?: string | undefined;
}): React.JSX.Element {
  return (
    <MicroCell figure={figure} {...(aside === undefined ? {} : { aside })}>
      {value === null ? null : (
        <span
          data-part="share"
          style={{
            width: percent(value, max),
            ...(provider === undefined ? {} : providerFill(provider)),
          }}
        />
      )}
    </MicroCell>
  );
}

/** How much of a limit is used. Without a limit there is nothing to fill. */
export function LimitBar({
  value,
  max,
  figure,
  aside,
  severity = "ok",
}: {
  readonly value: number | null;
  readonly max: number | null;
  readonly figure: ReactNode;
  readonly aside?: ReactNode;
  readonly severity?: "ok" | "warning" | "error";
}): React.JSX.Element {
  return (
    <MicroCell figure={figure} {...(aside === undefined ? {} : { aside })}>
      {value === null || max === null ? null : (
        <span
          data-part="share"
          data-sev={severity}
          style={{ width: percent(value, max) }}
        />
      )}
    </MicroCell>
  );
}

/** Time to the first token within the whole request, against the slowest row. */
export function LatencyBar({
  durationMs,
  ttftMs,
  maxMs,
  figure,
  aside,
}: {
  readonly durationMs: number | null;
  readonly ttftMs: number | null;
  readonly maxMs: number;
  readonly figure: ReactNode;
  readonly aside?: ReactNode;
}): React.JSX.Element {
  const first = Math.min(ttftMs ?? 0, durationMs ?? 0);
  return (
    <MicroCell figure={figure} {...(aside === undefined ? {} : { aside })}>
      {durationMs === null ? null : (
        <>
          <span data-part="ttft" style={{ width: percent(first, maxMs) }} />
          <span
            data-part="stream"
            style={{ width: percent(durationMs - first, maxMs) }}
          />
        </>
      )}
    </MicroCell>
  );
}

export function ProviderDot({
  provider,
}: {
  readonly provider: string;
}): React.JSX.Element {
  return (
    <span
      className="llm-dot"
      style={providerFill(provider)}
      aria-hidden="true"
    />
  );
}
