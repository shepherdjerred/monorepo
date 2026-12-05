import type { FunnelOutput } from "#shared/contract.ts";
import { percentile } from "./time-helpers.ts";

export type FunnelEntityEvent = {
  readonly ts: number;
  readonly stepMatches: readonly boolean[];
};

function traceFromStart(
  entityEvents: readonly FunnelEntityEvent[],
  startTs: number,
  stepCount: number,
  windowMs: number,
): number[] {
  const deadline = startTs + windowMs;
  const timestamps: number[] = [startTs];
  let currentStepIdx = 1;
  let lastTime = startTs;

  for (const candidate of entityEvents) {
    if (currentStepIdx >= stepCount || candidate.ts > deadline) break;
    if (
      candidate.ts >= lastTime &&
      candidate.stepMatches[currentStepIdx] === true
    ) {
      timestamps.push(candidate.ts);
      lastTime = candidate.ts;
      currentStepIdx += 1;
    }
  }
  return timestamps;
}

function evaluateEntityProgression(
  entityEvents: readonly FunnelEntityEvent[],
  stepCount: number,
  windowMs: number,
): {
  readonly bestReached: number;
  readonly bestTimestamps: readonly number[];
} {
  let bestReached = -1;
  let bestTimestamps: number[] = [];

  for (const startEv of entityEvents) {
    if (startEv.stepMatches[0] !== true) continue;
    const timestamps = traceFromStart(
      entityEvents,
      startEv.ts,
      stepCount,
      windowMs,
    );
    if (timestamps.length - 1 > bestReached) {
      bestReached = timestamps.length - 1;
      bestTimestamps = timestamps;
    }
    if (bestReached === stepCount - 1) break;
  }

  return { bestReached, bestTimestamps };
}

function ratio4(numerator: number, denominator: number): number {
  return denominator === 0
    ? 0
    : Math.round((numerator / denominator) * 10_000) / 10_000;
}

export function evaluateOrderedFunnel(options: {
  readonly steps: readonly {
    readonly event: string;
    readonly label?: string | undefined;
  }[];
  readonly windowMinutes: number;
  readonly eventsByEntity: ReadonlyMap<string, readonly FunnelEntityEvent[]>;
}): FunnelOutput {
  const { steps, windowMinutes, eventsByEntity } = options;
  const windowMs = windowMinutes * 60_000;
  const stepCounts = steps.map(() => 0);
  const stepDeltasSec: number[][] = steps.map(() => []);

  for (const entityEvents of eventsByEntity.values()) {
    const { bestReached, bestTimestamps } = evaluateEntityProgression(
      entityEvents,
      steps.length,
      windowMs,
    );
    for (let idx = 0; idx <= bestReached; idx += 1) {
      stepCounts[idx] = (stepCounts[idx] ?? 0) + 1;
      if (idx > 0) {
        const prevTs = bestTimestamps[idx - 1];
        const curTs = bestTimestamps[idx];
        if (prevTs !== undefined && curTs !== undefined) {
          stepDeltasSec[idx]?.push((curTs - prevTs) / 1000);
        }
      }
    }
  }

  const firstCount = stepCounts[0] ?? 0;
  const lastCount = stepCounts.at(-1) ?? 0;

  return {
    windowMinutes,
    overallConversionRate: ratio4(lastCount, firstCount),
    steps: steps.map((spec, idx) => {
      const count = stepCounts[idx] ?? 0;
      const prevCount = idx === 0 ? count : (stepCounts[idx - 1] ?? 0);
      return {
        index: idx,
        event: spec.event,
        label: spec.label ?? spec.event,
        count,
        conversionRateFromStart: ratio4(count, firstCount),
        conversionRateFromPrevious:
          idx === 0 ? (count > 0 ? 1 : 0) : ratio4(count, prevCount),
        medianSecondsFromPrevious:
          idx === 0 ? null : percentile(stepDeltasSec[idx] ?? [], 0.5),
      };
    }),
  };
}
