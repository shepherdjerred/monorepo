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
  readonly getApplicationFingerprint: (
    image: string,
  ) => Promise<string | undefined>;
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
  const candidateFingerprint = applicationImage
    ? await readers.getApplicationFingerprint(candidate)
    : await readers.getRuntimeFingerprint(candidate);
  const outcome = await runtimeOutcome(
    { image, candidate, original, candidateFingerprint },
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

type Inspected = Awaited<ReturnType<typeof inspect>>;

type Proof = {
  readonly exactHarnessChanged: boolean;
  readonly smoke: (name: string, reference: string) => Promise<void>;
};

async function proveCandidate(result: Inspected, proof: Proof) {
  if (!result.applicationImage) return;
  const { name, original, image, candidate, outcome } = result;
  if (original !== undefined && outcome === "content-unchanged") {
    // The original already passed the previous harness. Only a changed
    // harness needs to boot it again, never the discarded duplicate.
    if (proof.exactHarnessChanged)
      await proof.smoke(name, `${image}@${original.digest}`);
    return;
  }
  await proof.smoke(name, candidate);
}

/** Two candidates at most, including both registry reads and exact smokes.
 * Stop taking work on failure. Drain both workers and report the first
 * error in target order, even when a later image failed faster. */
export async function inspectCandidates(
  targets: readonly Target[],
  candidateId: string,
  readers: CandidateReaders,
  proof: Proof,
): Promise<Inspected[]> {
  const remaining = targets.entries();
  const results: Inspected[] = [];
  let failure: { index: number; error: unknown } | undefined;

  async function worker() {
    for (const [index, target] of remaining) {
      if (failure !== undefined) return;
      try {
        const result = await inspect(target, candidateId, readers);
        if (index > failedIndex()) return;
        await proveCandidate(result, proof);
        results[index] = result;
      } catch (error) {
        if (index < failedIndex()) failure = { index, error };
        return;
      }
    }
  }

  // Another worker can fail while the current inspection is in flight.
  function failedIndex() {
    return failure?.index ?? targets.length;
  }

  await Promise.all([worker(), worker()]);
  if (failure !== undefined) throw failure.error;
  return results;
}
