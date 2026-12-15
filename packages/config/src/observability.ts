import type {
  ChangeEvent,
  ResolverHooks,
} from "@shepherdjerred/config/resolver.ts";
import type { ConfigSourceName } from "@shepherdjerred/config/source.ts";

/**
 * Instrumentation for the resolver.
 *
 * ## Why this package owns no metrics client
 *
 * A Prometheus registry is per-process state, so a library that creates one
 * forces every consumer onto its choice — and this package is explicitly meant
 * to stay light enough to hand to someone self-hosting a bot, who has neither
 * Prometheus nor OpenTelemetry.
 *
 * So the hooks are injected and each consumer wires its own counters.
 */

/** Where a resolution failed, for the `stage` label. */
export type ResolutionErrorStage = "source" | "validate";

export type ResolveEvent = {
  readonly key: string;
  readonly source: ConfigSourceName;
  readonly durationMs: number;
};

export type MetricsRecorder = {
  readonly countResolution: (key: string, source: ConfigSourceName) => void;
  readonly countChange: (key: string, source: ConfigSourceName) => void;
  readonly countError: (key: string, stage: ResolutionErrorStage) => void;
  readonly observeDuration: (source: ConfigSourceName, seconds: number) => void;
};

export type LogSink = (message: string) => void;

export type ObservabilityOptions = {
  readonly metrics?: MetricsRecorder;
  /**
   * Receives one line per value change and one per source failure.
   *
   * There is deliberately no per-resolution logging: config reads sit on hot
   * paths (a per-guild check on a 30s poll, say), and a line per read would
   * bury the changes that actually matter.
   */
  readonly log?: LogSink;
};

/**
 * Builds resolver hooks from a metrics recorder and a log sink.
 *
 * Change lines carry the old value, the new value, and the layer that supplied
 * it, because "I set the env var and nothing happened" is the classic failure of
 * layered config and provenance is what answers it.
 */
export function createObservabilityHooks(
  options: ObservabilityOptions,
): ResolverHooks {
  const { metrics, log } = options;
  return {
    onResolve: (event: ResolveEvent) => {
      metrics?.countResolution(event.key, event.source);
      metrics?.observeDuration(event.source, event.durationMs / 1000);
    },
    onChange: (event: ChangeEvent) => {
      metrics?.countChange(event.key, event.source);
      log?.(
        `config ${event.key} changed: ${JSON.stringify(event.previous)} -> ${JSON.stringify(event.next)} (source: ${event.source})`,
      );
    },
    onSourceError: (key, source, message) => {
      metrics?.countError(key, "source");
      log?.(`config ${key}: source ${source} failed: ${message}`);
    },
  };
}
