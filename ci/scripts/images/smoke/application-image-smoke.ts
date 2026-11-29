import { retryTransientBuildx } from "../bake-retry.ts";
import { APPLICATION_IMAGE_TARGETS } from "../image-targets.ts";
import type { ImageCommandExecutor } from "../application-image-runtime.ts";

const applicationImageTargets = new Set(APPLICATION_IMAGE_TARGETS);

export async function runExactCandidateSmoke(
  options: {
    readonly target: string;
    readonly candidate: string;
    readonly contractHash: string;
  },
  executor: ImageCommandExecutor,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const { target, candidate, contractHash } = options;
  if (!applicationImageTargets.has(target))
    throw new Error(`Exact candidate smoke is not defined for ${target}`);
  const exitCode = await retryTransientBuildx(() =>
    executor(
      [
        "docker",
        "buildx",
        "build",
        "--builder",
        "ci",
        "--file",
        "ci/application-image-smoke.Dockerfile",
        "--build-arg",
        `CANDIDATE_IMAGE=${candidate}`,
        "--build-arg",
        `SMOKE_TARGET=${target}`,
        "--build-arg",
        `EXPECTED_CONTRACT_HASH=${contractHash}`,
        ".",
      ],
      environment,
    ),
  );
  if (exitCode !== 0)
    throw new Error(`Exact-digest smoke failed for ${target} (${candidate})`);
}
