import { DeliveryError } from "#domain/error.ts";
import {
  SCOUT_SUPPORT_INBOX_ARCHIVES,
  SCOUT_SUPPORT_INBOX_EPOCH,
  SCOUT_SUPPORT_INBOX_EPOCH_KEY,
  SCOUT_SUPPORT_INBOX_EPOCH_POINTER,
} from "@shepherdjerred/ops-model/static-release-targets.ts";
import type {
  ConfigurationRevision,
  PipelineDefinition,
  RegisterEnvironment,
  StoredRecipeDefinition,
  VersionSetRevision,
} from "#shared/contract.ts";
import { siteReleaseOf } from "#shared/model/recipe-view.ts";

export function validateScoutSitePipeline(pipeline: PipelineDefinition) {
  if (pipeline.kind !== "argocd" || pipeline.scoutSite === undefined) return;
  const stage = pipeline.application === "scout-beta" ? "beta" : "prod";
  const bucket = stage === "beta" ? "scout-frontend-beta" : "scout-frontend";
  if (
    !["scout-beta", "scout-prod"].includes(pipeline.application) ||
    pipeline.namespace !== pipeline.application ||
    pipeline.workerRollout?.target !== pipeline.application ||
    pipeline.workerRollout.imageComponent !== "image:scout-for-lol" ||
    pipeline.scoutSite.bucket !== bucket ||
    pipeline.scoutSite.archiveComponent !== `site:${bucket}`
  )
    throw new DeliveryError(
      "INVALID",
      "Combined Scout releases require their fixed backend application, worker profile and matching frontend archive flavor",
    );
}

export function validateScoutSiteEnvironment(
  input: RegisterEnvironment,
  pipeline: PipelineDefinition,
) {
  if (pipeline.kind !== "argocd" || pipeline.scoutSite === undefined) return;
  const stage = pipeline.application === "scout-beta" ? "beta" : "prod";
  if (
    input.serviceId !== "scout-for-lol" ||
    input.id !== `scout-for-lol/${stage}` ||
    input.application !== pipeline.application
  )
    throw new DeliveryError(
      "INVALID",
      "Combined Scout frontend and backend share the canonical beta or production environment",
    );
}

function requireScoutSupportInboxRecipe(
  site: ReturnType<typeof siteReleaseOf>,
  serviceId: string,
  configuration: Pick<ConfigurationRevision, "content" | "forwardOnly">,
) {
  const epoch = configuration.content[SCOUT_SUPPORT_INBOX_EPOCH_KEY];
  const usesEpochArchive = Object.values(SCOUT_SUPPORT_INBOX_ARCHIVES).some(
    (component) => component === site?.archiveComponent,
  );
  if (
    (epoch !== undefined || usesEpochArchive) &&
    (site === undefined ||
      !usesEpochArchive ||
      epoch !== SCOUT_SUPPORT_INBOX_EPOCH ||
      serviceId !== "scout-for-lol" ||
      site.archiveComponent !== SCOUT_SUPPORT_INBOX_ARCHIVES[site.bucket] ||
      !configuration.forwardOnly.includes(SCOUT_SUPPORT_INBOX_EPOCH_POINTER))
  )
    throw new DeliveryError(
      "INVALID",
      "Scout Support inbox retirement requires its forward-only schema epoch and matching frontend archive recipe",
    );
}

export function validateScoutSiteSelection(
  pipeline: StoredRecipeDefinition,
  version: VersionSetRevision,
  configuration: Pick<ConfigurationRevision, "content" | "forwardOnly">,
) {
  if (pipeline.kind === "static-site" && version.serviceId === "scout-for-lol")
    throw new DeliveryError(
      "INVALID",
      "Scout frontend activation requires the combined backend release lock",
    );
  const site = siteReleaseOf(pipeline);
  requireScoutSupportInboxRecipe(site, version.serviceId, configuration);
  if (site === undefined) return;
  const archive = version.components[site.archiveComponent];
  const image = version.components["image:scout-for-lol"];
  if (
    archive?.kind !== "archive" ||
    image?.kind !== "image" ||
    archive.requires["image:scout-for-lol"] !== image.digest
  )
    throw new DeliveryError(
      "INVALID",
      "Scout frontend archive must require the exact selected backend image digest",
    );
}
