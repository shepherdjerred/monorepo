import { Context } from "@temporalio/activity";
import { z } from "zod/v4";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import type { GlitterContextRawBundle } from "@shepherdjerred/glitter-context";
import type { StyleCard } from "@shepherdjerred/glitter-context/schema";
import {
  diffGlitterContextBundles,
  loadGlitterContextFromCorpusStore,
  publishGlitterContextToCorpusStore,
} from "#activities/glitter/context/glitter-context-s3-store.ts";
import { providerBudgetFailure } from "#lib/agent-runner/provider-budget.ts";
import { deferAiProviderBudget } from "#observability/metrics-ai-budget.ts";
import {
  glitterContextRefreshPeople,
  glitterContextRefreshRelationshipProposals,
  glitterContextRefreshRunsTotal,
} from "#observability/metrics-glitter.ts";
import { log } from "#observability/log.ts";
import {
  GlitterCorpusSnapshotPinSchema,
  loadVerifiedGlitterCorpus,
} from "./glitter-context-refresh-corpus.ts";
import {
  estimateRelationshipGenerationCost,
  proposeRelationships,
} from "./glitter-context-refresh-generate.ts";
import { GlitterEvidenceError } from "./glitter-context-refresh-evidence-error.ts";
import {
  estimateStyleGenerationCost,
  generateStyleCard,
} from "./style/glitter-context-refresh-style-generation.ts";
import { createCorpusGenerationArtifactStore } from "./glitter-context-refresh-cache.ts";
import {
  GenerationBudget,
  type GenerationBudgetSummary,
} from "./glitter-context-refresh-budget.ts";
import { applyRelationshipProposals } from "./glitter-context-refresh-relationships.ts";
import { prepareRelationshipEvaluation } from "./glitter-context-refresh-relationship-batching.ts";
import { selectStyleRefreshCandidates } from "./glitter-context-refresh-selection.ts";
import {
  shouldFailRefreshRun,
  shouldPersistRelationshipEvaluation,
  updateGenerationState,
} from "./glitter-context-refresh-state.ts";
import { createArchiveStore } from "#activities/discord-archive/discord-archive-store.ts";
import { glitterGuildProfile } from "#shared/discord-archive/guild-profiles.ts";
import { glitterContextRunIdentity } from "./glitter-context-refresh-identity.ts";

export const GlitterContextRefreshInputSchema = z
  .object({
    dryRun: z.boolean().default(false),
    maxEstimatedCostUsd: z.number().positive().default(10),
    now: z.iso.datetime({ offset: true }).optional(),
    snapshot: GlitterCorpusSnapshotPinSchema.optional(),
  })
  .strict();
export type GlitterContextRefreshInput = z.input<
  typeof GlitterContextRefreshInputSchema
>;

export type GlitterContextRefreshResult = {
  outcome: "s3-published" | "no-diff" | "dry-run";
  snapshotId: string;
  snapshotSha256: string;
  proposalSha256: string;
  eligiblePeople: string[];
  refreshedPeople: string[];
  /**
   * Eligible people whose card could not be regenerated this run, with the
   * reason. The run still refreshes everyone else and publishes to private S3.
   */
  skippedPeople: { personId: string; reason: string }[];
  relationshipProposalCount: number;
  generation: GenerationBudgetSummary;
  changedFiles: string[];
  snapshotPrefix: string | undefined;
  manifestSha256: string | undefined;
};

async function refreshCandidateStyleCard(input: {
  candidate: ReturnType<typeof selectStyleRefreshCandidates>[number];
  existingCard: StyleCard;
  sourceSnapshotSha256: string;
  artifactStore: ReturnType<typeof createCorpusGenerationArtifactStore>;
  budget: GenerationBudget;
}): Promise<{ refreshed: boolean; card?: StyleCard; skippedReason?: string }> {
  Context.current().heartbeat({
    phase: "style-card",
    personId: input.candidate.person.id,
  });
  // One person's evidence failing must not discard every other person's work.
  // Skip only on GlitterEvidenceError so transient S3/provider/budget errors
  // still trigger Temporal's activity retry.
  try {
    const card = await generateStyleCard({
      candidate: input.candidate,
      existingCard: input.existingCard,
      sourceSnapshotSha256: input.sourceSnapshotSha256,
      artifactStore: input.artifactStore,
      budget: input.budget,
    });
    return { refreshed: true, card };
  } catch (error: unknown) {
    if (!(error instanceof GlitterEvidenceError)) throw error;
    log("warning", "Glitter style card skipped", {
      personId: input.candidate.person.id,
      reason: error.message,
    });
    return { refreshed: false, skippedReason: error.message };
  }
}

function requireExistingStyleCard(
  existingCards: ReadonlyMap<string, StyleCard>,
  personId: string,
): StyleCard {
  const existingCard = existingCards.get(personId);
  if (existingCard === undefined) {
    throw new Error(`missing existing style card for ${personId}`);
  }
  return existingCard;
}

function throwGlitterContextRefreshError(error: unknown): never {
  const budget = providerBudgetFailure(error);
  if (budget !== undefined) {
    glitterContextRefreshRunsTotal.inc({ outcome: "provider-budget-deferred" });
    throw deferAiProviderBudget("glitter-context", budget);
  }
  glitterContextRefreshRunsTotal.inc({ outcome: "failed" });
  throw error;
}

export type GlitterContextRefreshActivities =
  typeof glitterContextRefreshActivities;

async function refreshAllCandidateStyleCards(params: {
  candidates: ReturnType<typeof selectStyleRefreshCandidates>;
  existingCards: Map<string, StyleCard>;
  currentStyleCards: Record<string, StyleCard>;
  sourceSnapshotSha256: string;
  artifactStore: ReturnType<typeof createCorpusGenerationArtifactStore>;
  budget: GenerationBudget;
}): Promise<{
  updatedStyleCards: Record<string, StyleCard>;
  refreshedPeople: Set<string>;
  skippedPeople: { personId: string; reason: string }[];
}> {
  const updatedStyleCards: Record<string, StyleCard> = {
    ...params.currentStyleCards,
  };
  const refreshedPeople = new Set<string>();
  const skippedPeople: { personId: string; reason: string }[] = [];
  for (const candidate of params.candidates) {
    const outcome = await refreshCandidateStyleCard({
      candidate,
      existingCard: requireExistingStyleCard(
        params.existingCards,
        candidate.person.id,
      ),
      sourceSnapshotSha256: params.sourceSnapshotSha256,
      artifactStore: params.artifactStore,
      budget: params.budget,
    });
    if (outcome.refreshed && outcome.card !== undefined) {
      refreshedPeople.add(candidate.person.id);
      updatedStyleCards[candidate.person.id] = outcome.card;
    } else if (outcome.skippedReason !== undefined) {
      skippedPeople.push({
        personId: candidate.person.id,
        reason: outcome.skippedReason,
      });
    }
  }
  glitterContextRefreshPeople.set({ state: "skipped" }, skippedPeople.length);
  if (
    shouldFailRefreshRun({
      candidateCount: params.candidates.length,
      refreshedCount: refreshedPeople.size,
    })
  ) {
    throw new Error(
      `every eligible person failed to refresh (${skippedPeople.map((skipped) => `${skipped.personId}: ${skipped.reason}`).join("; ")})`,
    );
  }
  return { updatedStyleCards, refreshedPeople, skippedPeople };
}

export const glitterContextRefreshActivities = {
  async refreshGlitterContext(
    rawInput: GlitterContextRefreshInput = {},
  ): Promise<GlitterContextRefreshResult> {
    const input = GlitterContextRefreshInputSchema.parse(rawInput);
    const refreshedAt = input.now ?? new Date().toISOString();
    const now = new Date(refreshedAt);
    const workflowExecution = Context.current().info.workflowExecution;
    if (workflowExecution === undefined) {
      throw new Error(
        "Glitter context refresh requires a Temporal workflow execution",
      );
    }
    const { runId, snapshotVersion } = glitterContextRunIdentity(
      workflowExecution.runId,
    );
    const heartbeat = () => {
      Context.current().heartbeat({ phase: "glitter-context-refresh", runId });
    };
    try {
      return await withActivityHeartbeat(
        { intervalMs: 10_000, heartbeat },
        async () => {
          const archiveStore = createArchiveStore(glitterGuildProfile());
          const [corpus, currentContext] = await Promise.all([
            loadVerifiedGlitterCorpus(input.snapshot),
            loadGlitterContextFromCorpusStore(archiveStore),
          ]);
          const generationArtifactStore = createCorpusGenerationArtifactStore(
            archiveStore,
            runId,
          );

          const { peopleDocument, relationshipsDocument } = currentContext;
          const generationState = currentContext.generationStateDocument;
          const candidates = selectStyleRefreshCandidates({
            people: peopleDocument.people,
            state: generationState.people,
            messages: corpus.messages,
            now,
          });
          glitterContextRefreshPeople.set(
            { state: "eligible" },
            candidates.length,
          );
          const existingCards = new Map<string, StyleCard>();
          for (const candidate of candidates) {
            const card = currentContext.styleCards[candidate.person.id];
            if (card === undefined) {
              throw new Error(
                `missing existing style card for ${candidate.person.id}`,
              );
            }
            existingCards.set(candidate.person.id, card);
          }

          const relationshipEvaluation = prepareRelationshipEvaluation({
            state: generationState,
            people: peopleDocument,
            relationships: relationshipsDocument,
            messages: corpus.messages,
            snapshotSha256: corpus.reference.snapshotSha256,
          });
          const generationBudget = new GenerationBudget(
            input.maxEstimatedCostUsd,
          );
          const stylePreflightCost = candidates.reduce(
            (total, candidate) =>
              total +
              estimateStyleGenerationCost({
                candidate,
                existingCard: requireExistingStyleCard(
                  existingCards,
                  candidate.person.id,
                ),
              }),
            0,
          );
          generationBudget.setPreflightEstimatedCostUsd(
            stylePreflightCost +
              estimateRelationshipGenerationCost(
                relationshipEvaluation.generationInput,
              ),
          );

          const { updatedStyleCards, refreshedPeople, skippedPeople } =
            await refreshAllCandidateStyleCards({
              candidates,
              existingCards,
              currentStyleCards: currentContext.styleCards,
              sourceSnapshotSha256: corpus.reference.snapshotSha256,
              artifactStore: generationArtifactStore,
              budget: generationBudget,
            });

          let updatedRelationships = relationshipsDocument;
          let relationshipProposalCount = 0;
          if (relationshipEvaluation.evaluated) {
            const proposals = await proposeRelationships({
              ...relationshipEvaluation.generationInput,
              artifactStore: generationArtifactStore,
              budget: generationBudget,
            });
            const applied = applyRelationshipProposals({
              document: relationshipsDocument,
              proposals,
              people: peopleDocument.people,
              evidence: relationshipEvaluation.evidence,
              snapshotSha256: corpus.reference.snapshotSha256,
              recordedAt: refreshedAt,
            });
            updatedRelationships = applied.document;
            relationshipProposalCount = applied.appliedCount;
          }

          const persistRelationshipEvaluation =
            shouldPersistRelationshipEvaluation({
              evaluated: relationshipEvaluation.evaluated,
              relationshipEvaluationProgressed:
                relationshipEvaluation.progressed,
              refreshedPeopleCount: refreshedPeople.size,
              relationshipProposalCount,
            });
          const updatedState = updateGenerationState({
            state: generationState,
            refreshedPeople,
            candidates,
            snapshotSha256: corpus.reference.snapshotSha256,
            refreshedAt,
            relationshipsEvaluated: persistRelationshipEvaluation,
            relationshipEvaluationComplete: relationshipEvaluation.complete,
            relationshipEvaluationProgressed: relationshipEvaluation.progressed,
            relationshipEvaluationCursor: relationshipEvaluation.cursor,
          });

          const beforeBundle: GlitterContextRawBundle = {
            peopleDocument: currentContext.peopleDocument,
            relationshipsDocument: currentContext.relationshipsDocument,
            loreDocument: currentContext.loreDocument,
            generationStateDocument: currentContext.generationStateDocument,
            styleCards: currentContext.styleCards,
          };
          const nextBundle: GlitterContextRawBundle = {
            peopleDocument: currentContext.peopleDocument,
            relationshipsDocument: updatedRelationships,
            loreDocument: currentContext.loreDocument,
            generationStateDocument: updatedState,
            styleCards: updatedStyleCards,
          };
          const { changedFiles, proposalSha256 } = diffGlitterContextBundles(
            beforeBundle,
            nextBundle,
          );

          glitterContextRefreshPeople.set(
            { state: "refreshed" },
            refreshedPeople.size,
          );
          glitterContextRefreshRelationshipProposals.set(
            relationshipProposalCount,
          );

          const baseResult = {
            snapshotId: corpus.reference.snapshotId,
            snapshotSha256: corpus.reference.snapshotSha256,
            proposalSha256,
            eligiblePeople: candidates.map((candidate) => candidate.person.id),
            refreshedPeople: [...refreshedPeople].toSorted(),
            skippedPeople,
            relationshipProposalCount,
            generation: generationBudget.summary(),
            changedFiles,
          };
          if (changedFiles.length === 0) {
            glitterContextRefreshRunsTotal.inc({ outcome: "no-diff" });
            return {
              ...baseResult,
              outcome: "no-diff",
              snapshotPrefix: undefined,
              manifestSha256: undefined,
            };
          }
          if (input.dryRun) {
            glitterContextRefreshRunsTotal.inc({ outcome: "dry-run" });
            return {
              ...baseResult,
              outcome: "dry-run",
              snapshotPrefix: undefined,
              manifestSha256: undefined,
            };
          }

          const published = await publishGlitterContextToCorpusStore({
            store: archiveStore,
            bundle: nextBundle,
            version: snapshotVersion,
            uploadedAt: refreshedAt,
            source: "temporal-glitter-context-refresh",
          });
          glitterContextRefreshRunsTotal.inc({ outcome: "s3-published" });
          return {
            ...baseResult,
            outcome: "s3-published",
            snapshotPrefix: published.snapshotPrefix,
            manifestSha256: published.manifestSha256,
          };
        },
      );
    } catch (error: unknown) {
      throwGlitterContextRefreshError(error);
    }
  },
};
