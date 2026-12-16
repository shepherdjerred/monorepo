import {
  AgentKeySchema,
  type AgentKey,
  type DiscoverHit,
} from "#shared/contract.ts";

/**
 * Match a Brim transcript source id to an existing agent key.
 * There is no separate transcript index: the only candidates are agent keys
 * the registry already stores.
 *
 * A match is clear when the source id is that agent key, `source:sourceId`
 * is that agent key, or exactly one key's session id (the text after the first
 * colon) is the source id or its `.jsonl` basename. Several candidates leave
 * the hit unattached.
 */
export function matchTranscriptAgentKey(
  source: string,
  sourceId: string,
  agentKeys: readonly string[],
): string | null {
  const exact: string[] = [];
  const sessionMatches: string[] = [];
  for (const agentKey of agentKeys) {
    if (agentKey === sourceId || agentKey === `${source}:${sourceId}`) {
      exact.push(agentKey);
      continue;
    }
    if (sessionIdMatchesSource(sourceId, sessionPortion(agentKey))) {
      sessionMatches.push(agentKey);
    }
  }
  const uniqueExact = [...new Set(exact)];
  if (uniqueExact.length === 1) return uniqueExact[0] ?? null;
  if (uniqueExact.length > 1) return null;
  const uniqueSession = [...new Set(sessionMatches)];
  return uniqueSession.length === 1 ? (uniqueSession[0] ?? null) : null;
}

function sessionPortion(agentKey: string): string | null {
  const index = agentKey.indexOf(":");
  if (index <= 0 || index === agentKey.length - 1) return null;
  return agentKey.slice(index + 1);
}

function transcriptBasename(sourceId: string): string {
  const slash = Math.max(sourceId.lastIndexOf("/"), sourceId.lastIndexOf("\\"));
  return slash < 0 ? sourceId : sourceId.slice(slash + 1);
}

function validatedAgentKey(candidate: string | null): AgentKey | null {
  if (candidate === null) return null;
  const parsed = AgentKeySchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export function transcriptDiscoverHit(input: {
  readonly source: string;
  readonly sourceId: string;
  readonly title: string;
  readonly workspace: string | null;
  readonly excerpt: string | null;
  readonly timestamp: string;
  readonly agentKeys: readonly string[];
}): DiscoverHit {
  return {
    kind: "transcript",
    id: `${input.source}:${input.sourceId}`,
    title: input.title,
    subtitle: [input.source, input.workspace]
      .flatMap((part) => (part === null ? [] : [part]))
      .join(" · "),
    agentKey: validatedAgentKey(
      matchTranscriptAgentKey(input.source, input.sourceId, input.agentKeys),
    ),
    ref: input.sourceId,
    url: null,
    excerpt: input.excerpt,
    timestamp: input.timestamp,
    score: 65,
  };
}

function sessionIdMatchesSource(
  sourceId: string,
  sessionId: string | null,
): boolean {
  if (sessionId === null || sessionId.length === 0) return false;
  if (sourceId === sessionId) return true;
  const base = transcriptBasename(sourceId);
  return base === sessionId || base === `${sessionId}.jsonl`;
}
