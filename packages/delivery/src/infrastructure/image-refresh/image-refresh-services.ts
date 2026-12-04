import type { OwnerRegistry } from "@shepherdjerred/ops-model/delivery-catalog/publication-owners.ts";
import { assertImageRefreshJob } from "@shepherdjerred/ops-model/image-refresh-job.ts";
import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import type { Principal } from "#shared/contract.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import {
  createImageRefreshVerifier,
  StaleImageRefreshSource,
} from "./image-refresh-verifier.ts";
import { createImageRefreshSourcePolicy } from "./image-refresh-source-policy.ts";
import {
  createImageRefreshFreeze,
  imageRefreshServiceOwners,
} from "./image-refresh-freeze.ts";
import { createImageRefreshJobObserver } from "./image-refresh-job-observer.ts";
import { createImageRefreshAuthorizer } from "./image-refresh-attestation.ts";
import { createImageRefreshReader } from "#infrastructure/kubernetes/image-refresh-reader.ts";
import { reviewImageRefreshToken } from "#infrastructure/kubernetes/image-refresh-token-review.ts";
import { createImageRefreshDigestVerifier } from "./image-refresh-registry.ts";
import { observeImageRefreshResult } from "./image-refresh-result-observer.ts";
import { ImageRefreshFrozenInputSchema } from "./image-refresh-intents.ts";
import { settleImageRefresh } from "./image-refresh-settlement.ts";
import { imageRefreshSourceArtifact } from "./image-refresh-baseline.ts";

export async function requireFrozenRegistry(
  registry: () => Promise<OwnerRegistry>,
  catalogV2: boolean,
) {
  const current = await registry();
  if ((current === "v2") !== catalogV2)
    throw new StaleImageRefreshSource(
      "Image refresh publication catalog changed before settlement",
    );
}

/** Assemble all production readers only once the exact runner and registry mode are trusted. */
export function createImageRefreshServices(input: {
  delivery: Delivery;
  repositoryId: number;
  ciOrigin: string;
  ciToken: string | undefined;
  githubToken: string | undefined;
  approvedRunnerImage: string;
  signingKey: string;
  registryCredentials: { username: string; token: string };
  kubernetesIdentityDirectory: string;
  registry: () => Promise<OwnerRegistry>;
}) {
  const source = createImageRefreshVerifier({
    origin: input.ciOrigin,
    repositoryId: input.repositoryId,
    ciToken: input.ciToken,
    githubToken: input.githubToken,
    allowVerifiedAncestor: true,
  });
  const reader = createImageRefreshReader(input.kubernetesIdentityDirectory);
  const policy = createImageRefreshSourcePolicy({
    githubToken: input.githubToken,
    registry: input.registry,
  });
  const services = async (sourceRevision: string) => {
    return imageRefreshServiceOwners(await policy(sourceRevision));
  };
  const freeze = createImageRefreshFreeze({
    sourceArtifact: imageRefreshSourceArtifact(
      input.delivery.database,
      input.repositoryId,
    ),
    repositoryId: input.repositoryId,
    ciOrigin: input.ciOrigin,
    approvedRunnerImage: input.approvedRunnerImage,
    verifiedSourcePolicy: policy,
    verifySource: source.source,
  });
  const verifyJob = createImageRefreshJobObserver({
    approvedRunnerImage: input.approvedRunnerImage,
    readJob: reader.readJob,
    sourceVerifier: source,
  });
  const authorize = createImageRefreshAuthorizer({
    database: input.delivery.database,
    approvedRunnerImage: input.approvedRunnerImage,
    signingKey: input.signingKey,
    reviewToken: (token, audience) =>
      reviewImageRefreshToken(
        input.kubernetesIdentityDirectory,
        token,
        audience,
      ),
    readPod: reader.readPod,
    readJob: reader.readJob,
    sourceVerifier: source,
  });
  const settle = (requestId: string, actor: Principal) =>
    settleImageRefresh({
      database: input.delivery.database,
      requestId,
      actor,
      repositoryId: input.repositoryId,
      observeTerminalFailure: async (intent) => {
        if (
          intent.jobNamespace === null ||
          intent.jobName === null ||
          intent.jobUid === null ||
          intent.runnerImage !== input.approvedRunnerImage
        )
          throw new DeliveryError(
            "FORBIDDEN",
            "Image refresh has no trusted Job binding",
          );
        const raw = await reader.readJob(intent.jobNamespace, intent.jobName);
        assertImageRefreshJob(
          raw,
          { intentId: intent.id, runnerImage: intent.runnerImage },
          intent.jobUid,
        );
        const job = z
          .object({
            status: z
              .object({
                conditions: z
                  .array(z.object({ type: z.string(), status: z.string() }))
                  .optional(),
              })
              .optional(),
          })
          .parse(raw);
        const failed =
          job.status?.conditions?.some(
            (condition) =>
              condition.type === "Failed" && condition.status === "True",
          ) ?? false;
        const complete =
          job.status?.conditions?.some(
            (condition) =>
              condition.type === "Complete" && condition.status === "True",
          ) ?? false;
        if (failed && complete)
          throw new DeliveryError(
            "INVALID",
            "Image refresh Job has contradictory terminal conditions",
          );
        if (!failed) return null;
        try {
          await source.source({
            requestId: intent.id,
            sourceRevision: intent.sourceRevision,
            sourceCiUrl: intent.sourceCiUrl,
          });
        } catch (error) {
          if (error instanceof StaleImageRefreshSource) return "superseded";
          throw error;
        }
        return "failed";
      },
      observe: async (intent) => {
        if (
          intent.jobNamespace === null ||
          intent.jobName === null ||
          intent.jobUid === null ||
          intent.attestedPodUid === null ||
          intent.attestedPodName === null ||
          intent.runnerImage !== input.approvedRunnerImage
        )
          throw new DeliveryError(
            "FORBIDDEN",
            "Image refresh Job has no trusted Pod binding",
          );
        const frozen = ImageRefreshFrozenInputSchema.parse({
          sourcePipelineNumber: intent.sourcePipelineNumber,
          runnerImage: intent.runnerImage,
          catalogV2: intent.catalogV2,
          originalArtifacts: intent.originalArtifacts,
          targets: intent.targets,
        });
        return observeImageRefreshResult({
          intent: {
            id: intent.id,
            sourceRevision: intent.sourceRevision,
            sourceCiUrl: intent.sourceCiUrl,
            ...frozen,
            jobNamespace: intent.jobNamespace,
            jobName: intent.jobName,
            jobUid: intent.jobUid,
            attestedPodUid: intent.attestedPodUid,
          },
          podName: intent.attestedPodName,
          ...reader,
          verifySource: async () => {
            await source.source({
              requestId: intent.id,
              sourceRevision: intent.sourceRevision,
              sourceCiUrl: intent.sourceCiUrl,
            });
            await requireFrozenRegistry(input.registry, intent.catalogV2);
          },
          verifyDigest: createImageRefreshDigestVerifier(
            intent.id,
            input.registryCredentials,
          ),
        });
      },
    });
  return {
    routes: {
      sourcePolicy: "verified-ancestor" as const,
      verifySource: source.source,
      freeze,
      verifyJob,
      settle,
      services,
    },
    authorize,
  };
}
