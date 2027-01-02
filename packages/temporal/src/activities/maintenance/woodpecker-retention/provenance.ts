import {
  DeliveryClientError,
  type DeliveryClient,
} from "@shepherdjerred/delivery/client";
import {
  catalogService,
  firstPartyOwner,
} from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { catalogApplicationEnvironment } from "@shepherdjerred/ops-model/delivery-catalog/applications.ts";

/** CI publisher offsets Woodpecker numbers by 1,000,000 (pipeline/emit.ts). */
export function artifactPipelineNumber(version: string): number | undefined {
  const match = /^2\.0\.0-(\d+)(?:@sha256:[a-f0-9]{64})?$/.exec(version);
  if (match === null) return undefined;
  const number = Number(match[1]) - 1_000_000;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

export type ResolveImage = (
  image: string,
  repositoryId: number,
) => Promise<readonly number[] | undefined>;

async function qualified<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch (error: unknown) {
    if (
      error instanceof DeliveryClientError &&
      error.status === 404 &&
      error.code === "NOT_FOUND"
    )
      return;
    throw error;
  }
}

type Pin = { uri: string; name: string; digest: string };

async function imageBuilds(
  delivery: Pick<DeliveryClient, "findQualifiedArtifact">,
  { name, uri, digest }: Pin,
  repositoryId: number,
) {
  const component = `image:${name}`;
  const owner = firstPartyOwner(component);
  if (owner === undefined) return;
  // A split service can still deploy an image qualified under the original
  // group service. Only the same package's exact qualified record is proof.
  const group = catalogService(owner.group);
  const services = [owner.id];
  if (
    group &&
    group.id !== owner.id &&
    group.package !== undefined &&
    group.package === owner.package
  )
    services.push(group.id);
  for (const serviceId of services) {
    const artifact = await qualified(() =>
      delivery.findQualifiedArtifact({
        serviceId,
        component,
        kind: "image",
        digest,
        originKind: "first-party",
      }),
    );
    if (artifact === undefined) continue;
    if (
      artifact.kind !== "image" ||
      artifact.origin.kind !== "first-party" ||
      artifact.serviceId !== serviceId ||
      artifact.component !== component ||
      artifact.uri !== uri ||
      artifact.digest !== digest
    )
      return;
    return producerPipelines(artifact, repositoryId, name);
  }
  return;
}

// Retained CI images can carry a prior build's version when registered again.
// Protect both pipelines. An impossible ordering or foreign ID proves neither.
function producerPipelines(
  artifact: { id: string; version: string },
  repositoryId: number,
  name: string,
) {
  const original = artifactPipelineNumber(artifact.version);
  const registered = Number(artifact.id.split("/")[2]);
  if (
    original === undefined ||
    !Number.isSafeInteger(registered) ||
    registered < original ||
    artifact.id !==
      `ci/${String(repositoryId)}/${String(registered)}/image/${name}`
  )
    return;
  return [registered, original];
}

export function imagePipelineResolver(
  delivery: Pick<DeliveryClient, "findQualifiedArtifact">,
): ResolveImage {
  // Resolve each immutable pin once per Activity. The pre-delete guards
  // still re-list live pods and deployments and discover every new digest.
  const proven = new Map<string, readonly number[] | undefined>();
  return async (image, repositoryId) => {
    const match =
      /^((?:docker\.io|ghcr\.io)\/shepherdjerred\/([a-z0-9._-]+))(?::selected)?@(sha256:[a-f0-9]{64})$/u.exec(
        image,
      );
    const [, uri, name, digest] = match ?? [];
    if (uri === undefined || name === undefined || digest === undefined) return;
    const key = `${String(repositoryId)}/${uri}@${digest}`;
    if (!proven.has(key))
      proven.set(
        key,
        await imageBuilds(delivery, { uri, name, digest }, repositoryId),
      );
    return proven.get(key);
  };
}

export type VerifyMirror = (
  application: string,
  chart: string,
  uri: string,
  version: string,
) => Promise<boolean>;

// First-party chart storage also mirrors acquired third-party packages.
// The catalog and Delivery must agree on this exact upstream artifact.
export function upstreamMirrorVerifier(
  delivery: Pick<DeliveryClient, "latestQualifiedArtifact">,
): VerifyMirror {
  const proven = new Map<string, boolean>();
  return async (application, chart, uri, version) => {
    const serviceId = catalogApplicationEnvironment(application)?.split("/")[0];
    if (serviceId === undefined) return false;
    const component = `chart:${chart}`;
    const declared = catalogService(serviceId)?.components.find(
      (row) => row.name === component,
    );
    if (declared?.producer !== "acquisition") return false;
    const key = JSON.stringify([serviceId, component, uri, version]);
    if (!proven.has(key)) {
      const artifact = await qualified(() =>
        delivery.latestQualifiedArtifact({
          serviceId,
          component,
          kind: "chart",
        }),
      );
      proven.set(
        key,
        artifact?.kind === "chart" &&
          artifact.component === component &&
          artifact.serviceId === serviceId &&
          artifact.origin.kind === "upstream" &&
          artifact.origin.name === chart &&
          artifact.version === version &&
          artifact.uri === `${uri}/charts/${chart}-${version}.tgz`,
      );
    }
    return proven.get(key) === true;
  };
}
