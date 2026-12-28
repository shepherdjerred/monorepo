import type { ArtifactVersion } from "../../../../packages/delivery/src/shared/contract.ts";
import { runtimeOutcome } from "../application-image-runtime.ts";
import type { RegistryAccessVerifier } from "../dockerhub-access.ts";
import { APPLICATION_IMAGE_TARGETS } from "../image-targets.ts";

const applicationImageTargets = new Set(APPLICATION_IMAGE_TARGETS);

type Target = {
  readonly name: string;
  readonly original: ArtifactVersion | undefined;
};

export type CandidateReaders = {
  readonly getManifestDigest: (image: string) => Promise<string>;
  readonly verifyRegistryAccess: RegistryAccessVerifier;
  readonly verifySourceLabel: (image: string) => Promise<void>;
  readonly getRuntimeFingerprint: (
    image: string,
  ) => Promise<string | undefined>;
};

async function inspect(
  { name, original }: Target,
  candidateId: string,
  readers: CandidateReaders,
) {
  const image = `docker.io/shepherdjerred/${name}`;
  const digest = await readers.getManifestDigest(
    `${image}:candidate-${candidateId}`,
  );
  const candidate = `${image}@${digest}`;
  await readers.verifyRegistryAccess(name, digest);
  const applicationImage = applicationImageTargets.has(name);
  if (applicationImage) await readers.verifySourceLabel(candidate);
  const outcome = await runtimeOutcome(
    { image, candidate, original },
    readers.getRuntimeFingerprint,
  );
  return {
    name,
    original,
    image,
    digest,
    candidate,
    applicationImage,
    outcome,
  };
}

/** Only the current image and its successor may be in flight. The caller
 * finishes each smoke and tag before asking for the next result. */
export async function* inspectCandidates(
  targets: readonly Target[],
  candidateId: string,
  readers: CandidateReaders,
) {
  const remaining = targets.values();
  let failed = false;
  async function read(target: Target) {
    // Observe a rejection immediately, but report the original failure in
    // target order even when the later inspection finishes first.
    try {
      return await inspect(target, candidateId, readers);
    } catch (error) {
      failed = true;
      return { error };
    }
  }
  function start() {
    if (failed) return;
    const target = remaining.next();
    if (target.done === true) return;
    return read(target.value);
  }

  let pending = start();
  try {
    while (pending !== undefined) {
      const current = pending;
      pending = start();
      const result = await current;
      if ("error" in result) throw result.error;
      yield result;
    }
  } finally {
    // A failed inspection, smoke or publication may leave one read outstanding.
    await pending;
  }
}
