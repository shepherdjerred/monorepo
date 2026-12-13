import { ManagedResourcesSchema } from "homelab/scripts/argocd/argocd-apply-safety.ts";
import { hasLiveLegacyMediaIngresses } from "homelab/scripts/argocd/argocd-media-ingress-prunes.ts";
import type { RenderedApplication } from "./application.ts";
import { applicationProgress } from "./application-proof.ts";
import { hasLiveLegacyLivemapRoutes } from "#lib/delivery/livemap/prune.ts";

type SettledApplication = Extract<
  ReturnType<typeof applicationProgress>,
  { settled: true }
>;

type ArgoRead = (path: string) => Promise<unknown>;

export async function settledLivemapRetirement(
  rendered: RenderedApplication,
  requestId: string,
  previous: SettledApplication,
  read: ArgoRead,
) {
  const app = encodeURIComponent(rendered.name);
  const managed = await read(`${app}/managed-resources`);
  if (hasLiveLegacyLivemapRoutes(managed)) return null;
  const refreshed = applicationProgress(
    await read(`${app}?refresh=hard`),
    rendered,
    requestId,
  );
  if (!refreshed.settled) return null;
  if (
    refreshed.uid !== previous.uid ||
    refreshed.operationId !== previous.operationId
  )
    throw new Error(
      "Owned Minecraft LiveMap prune operation changed during readback",
    );
  return hasLiveLegacyLivemapRoutes(await read(`${app}/managed-resources`))
    ? null
    : refreshed;
}

export async function settledMediaIngressRetirement(
  rendered: RenderedApplication,
  requestId: string,
  previous: SettledApplication,
  read: ArgoRead,
) {
  const app = encodeURIComponent(rendered.name);
  const refreshed = applicationProgress(
    await read(`${app}?refresh=hard`),
    rendered,
    requestId,
  );
  if (refreshed.uid !== previous.uid)
    throw new Error("Application incarnation changed while waiting");
  if (!refreshed.settled) return null;
  if (
    refreshed.operationId !== previous.operationId ||
    refreshed.mediaIngressRetirement !== true
  )
    throw new Error(
      "Owned Media ingress prune operation changed while waiting",
    );
  const managed = ManagedResourcesSchema.parse(
    await read(`${app}/managed-resources`),
  ).items;
  return hasLiveLegacyMediaIngresses(managed) ? null : refreshed;
}

export async function settledRouteRetirement(options: {
  rendered: RenderedApplication;
  requestId: string;
  previous: SettledApplication;
  livemapRetirementRequested: boolean;
  read: ArgoRead;
}): Promise<SettledApplication | null> {
  const { rendered, requestId, previous, livemapRetirementRequested, read } =
    options;
  if (previous.mediaIngressRetirement === true)
    return await settledMediaIngressRetirement(
      rendered,
      requestId,
      previous,
      read,
    );
  if (livemapRetirementRequested)
    return await settledLivemapRetirement(rendered, requestId, previous, read);
  return previous;
}
