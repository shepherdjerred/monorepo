import type { z } from "zod";
import type {
  BacklinksResult,
  MentionsInputSchema,
} from "#shared/mentions-contract.ts";
import { IncidentError } from "#domain/errors.ts";
import {
  aggregateBacklinkSources,
  evaluateIncidentCandidate,
  mentionCandidateQuery,
  normalizeMentionRef,
  type BacklinkSourceRunner,
} from "#domain/mentions.ts";
import type { ServiceOptions } from "#server/service-core.ts";

export function createMentionsQuery(options: ServiceOptions) {
  return async (
    input: z.output<typeof MentionsInputSchema>,
  ): Promise<BacklinksResult> => {
    const target = normalizeMentionRef(input.ref);
    if (target === null) {
      throw new IncidentError(
        "BAD_REQUEST",
        `"${input.ref}" is not a recognized entity reference`,
      );
    }
    const localSource: BacklinkSourceRunner = {
      source: "incidents",
      fetch: async (ref, limit) => {
        const candidates = await options.repository.findMentionCandidates(
          mentionCandidateQuery(ref, limit),
        );
        return candidates
          .map((candidate) =>
            evaluateIncidentCandidate(
              candidate.incident,
              candidate.events,
              ref,
              options.publicOrigin,
            ),
          )
          .filter((item) => item !== null)
          .slice(0, limit);
      },
    };
    const runners =
      input.localOnly === true
        ? [localSource]
        : [localSource, ...(options.backlinkSources ?? [])];
    return aggregateBacklinkSources(
      target,
      runners,
      input.limit,
      options.backlinkTimeoutMs,
    );
  };
}
