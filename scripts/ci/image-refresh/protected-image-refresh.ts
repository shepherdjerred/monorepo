import { z } from "zod";
import { ArtifactVersionSchema } from "../../../packages/delivery/src/shared/artifact-contract.ts";
import { publicationOwners } from "../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import {
  CANONICAL_IMAGE_TARGETS,
  qualifiedImage,
} from "../../lib/image-pin-catalog.ts";
import {
  ensureBuilder,
  execute,
  pushImages,
  runSmoke,
} from "../../../ci/scripts/images/bake-images.ts";
import { scanProtectedImages } from "./image-refresh-scan.ts";

/** Fresh results and retained originals form the complete final image set. */
export function finalImageDigests(
  fresh: Readonly<Record<string, string>>,
  retained: readonly z.infer<typeof ArtifactVersionSchema>[],
): Record<string, string> {
  const result: Record<string, string> = { ...fresh };
  for (const artifact of retained) {
    const match = /^docker\.io\/(shepherdjerred\/[a-z0-9][a-z0-9_-]*)$/u.exec(
      artifact.uri,
    );
    if (artifact.kind !== "image" || match?.[1] === undefined)
      throw new Error("Retained artifact is not a first-party image");
    const image = match[1];
    if (result[image] !== undefined && result[image] !== artifact.digest)
      throw new Error(`Conflicting final image digests for ${image}`);
    result[image] = artifact.digest;
  }
  return result;
}

/** This input must be supplied by the protected Job's server-frozen intent. */
export const ProtectedRefreshInputSchema = z
  .object({
    requestId: z.uuid(),
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/u),
    buildNumber: z.string().regex(/^[1-9]\d*$/u),
    catalogV2: z.boolean(),
    originalArtifacts: z.array(ArtifactVersionSchema),
    targets: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/u)).min(1),
  })
  .strict();

function qualifiedOriginals(
  input: z.infer<typeof ProtectedRefreshInputSchema>,
  owners: ReturnType<typeof publicationOwners>,
) {
  const originals = new Map<string, z.infer<typeof ArtifactVersionSchema>>();
  for (const artifact of input.originalArtifacts) {
    const match = /^image:(.+)$/u.exec(artifact.component);
    if (match?.[1] === undefined)
      throw new Error("Refresh inventory contains a non-image artifact");
    if (originals.has(match[1]))
      throw new Error(`Duplicate image in refresh inventory: ${match[1]}`);
    originals.set(match[1], qualifiedImage(match[1], artifact, owners));
  }
  return originals;
}

/** The signed inventory is a complete subset for exactly one canonical service. */
export function signedTargets(
  input: z.infer<typeof ProtectedRefreshInputSchema>,
  owners: ReturnType<typeof publicationOwners>,
  originals: ReadonlyMap<string, z.infer<typeof ArtifactVersionSchema>>,
) {
  const canonical = new Set(CANONICAL_IMAGE_TARGETS);
  let service: string | undefined;
  for (const [index, target] of input.targets.entries()) {
    if (index > 0 && target <= (input.targets[index - 1] ?? ""))
      throw new Error("Signed refresh targets must be unique and sorted");
    if (!canonical.has(target))
      throw new Error(`Unknown signed image target ${target}`);
    if (!owners.imageActive(target))
      throw new Error(`Inactive signed image target ${target}`);
    const owner = owners.image(target);
    if (service !== undefined && owner !== service)
      throw new Error("Signed refresh targets must belong to one service");
    service = owner;
    if (!originals.has(target))
      throw new Error(`Signed target ${target} lacks its original image`);
  }
  if (originals.size !== input.targets.length)
    throw new Error("Signed refresh inventory differs from its target subset");
  return [...input.targets];
}

export async function runProtectedImageRefresh(
  raw: unknown,
  dependencies: {
    executor?: typeof execute;
    prepareBuilder?: typeof ensureBuilder;
    smoke?: typeof runSmoke;
    push?: typeof pushImages;
    scan?: typeof scanProtectedImages;
  } = {},
) {
  const input = ProtectedRefreshInputSchema.parse(raw);
  const executor = dependencies.executor ?? execute;
  const owners = publicationOwners(input.catalogV2 ? "v2" : "v1");
  const originals = qualifiedOriginals(input, owners);
  const targets = signedTargets(input, owners, originals);
  const head = await executor(["git", "rev-parse", "HEAD"]);
  if (head.exitCode !== 0 || head.stdout.trim() !== input.sourceRevision)
    throw new Error("Refresh checkout differs from its frozen source revision");
  const caddyfile = "/workspace/tmp/caddyfile.generated";
  const generated = await executor([
    "bun",
    "--no-install",
    "packages/homelab/src/cdk8s/scripts/generate-caddyfile.ts",
    caddyfile,
  ]);
  if (generated.exitCode !== 0)
    throw new Error("Could not generate the smoke Caddyfile");
  const hash = await executor([
    "bun",
    "--no-install",
    "packages/scout-for-lol/scripts/contract-hash.ts",
  ]);
  if (hash.exitCode !== 0 || hash.stdout.trim() === "")
    throw new Error("Could not generate the Scout contract hash");
  const contractHash = hash.stdout.trim();
  const environment = {
    ...Bun.env,
    CI_COMMIT_SHA: input.sourceRevision,
    CADDYFILE_SMOKE_PATH: caddyfile,
  };
  await (dependencies.prepareBuilder ?? ensureBuilder)(executor);
  await (dependencies.smoke ?? runSmoke)(
    targets,
    contractHash,
    executor,
    environment,
  );
  let receipt:
    | {
        digests: Readonly<Record<string, string>>;
        retained: readonly z.infer<typeof ArtifactVersionSchema>[];
      }
    | undefined;
  await (dependencies.push ?? pushImages)(
    {
      targets,
      commit: input.sourceRevision,
      buildNumber: input.buildNumber,
      contractHash,
      refresh: true,
      candidateId: input.requestId,
    },
    {
      owners,
      environment,
      readRetainableImages: () => Promise.resolve(originals),
      writeDeliveryMetadata: (digests, retained) => {
        receipt = { digests, retained };
        return Promise.resolve();
      },
      writeText: () => Promise.resolve(0),
    },
  );
  if (receipt === undefined)
    throw new Error("Refresh produced no image receipt");
  const osScans = await (dependencies.scan ?? scanProtectedImages)(
    finalImageDigests(receipt.digests, receipt.retained),
  );
  return {
    requestId: input.requestId,
    sourceRevision: input.sourceRevision,
    targets,
    osScans,
    ...receipt,
  };
}
