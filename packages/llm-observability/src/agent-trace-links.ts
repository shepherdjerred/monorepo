import {
  createOptionalAgentsRegistryClient,
  type AgentsRegistryError,
  type FetchLike,
} from "@shepherdjerred/agent-identity/client";
import {
  AgentKeySchema,
  type AgentKey,
} from "@shepherdjerred/agent-identity/schema";

const SOURCE = "llm-observability";

export type RecordedTraceEvent = {
  readonly agentKey: AgentKey;
  readonly traceId: string;
  readonly service: string;
  readonly callSite: string;
  readonly model?: string | undefined;
  readonly spanName?: string | undefined;
};

export type OnTraceRecorded = (event: RecordedTraceEvent) => void;

export type AgentTraceLinkRecorderOptions = {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly onError?: ((error: AgentsRegistryError) => void) | undefined;
};

const noopTraceRecorder: OnTraceRecorded = () => {
  // Disabled when AGENTS_API_URL is not configured.
};

/**
 * Builds an `OnTraceRecorded` callback that emits best-effort `trace` links
 * (`kind: "trace"`, `role: "executor"`, `ref: traceId`) to `packages/agents`.
 * Returns a no-op callback when `baseUrl` is unset.
 */
export function createAgentTraceLinkRecorder(
  options: AgentTraceLinkRecorderOptions = {},
): OnTraceRecorded {
  const client = createOptionalAgentsRegistryClient(options);
  if (client === null) return noopTraceRecorder;

  return (event) => {
    const parsedKey = AgentKeySchema.safeParse(event.agentKey);
    if (!parsedKey.success || event.traceId.trim().length === 0) return;
    void client.upsertLinks({
      agentKey: parsedKey.data,
      source: SOURCE,
      links: [
        {
          kind: "trace",
          ref: event.traceId,
          title: `${event.service}:${event.callSite}`,
          source: SOURCE,
          role: "executor",
          metadata: {
            service: event.service,
            callSite: event.callSite,
            ...(event.model === undefined ? {} : { model: event.model }),
            ...(event.spanName === undefined
              ? {}
              : { spanName: event.spanName }),
          },
        },
      ],
    });
  };
}

/** Invokes an optional `onTraceRecorded` hook without ever failing the caller. */
export function notifyTraceRecorded(
  onTraceRecorded: OnTraceRecorded | undefined,
  event: RecordedTraceEvent,
): void {
  if (onTraceRecorded === undefined) return;
  try {
    onTraceRecorded(event);
  } catch {
    // Best-effort telemetry hooks must never fail the traced operation.
  }
}
