import { INFRASTRUCTURE_IMAGE_TARGETS } from "../image-targets.ts";
import { caddyfileEntitlementArguments } from "../../migration-core.ts";
import { retryTransientBuildx } from "../bake-retry.ts";
import { renderBakeConfig, serializeBakeConfig } from "../bake/config.ts";
import type { CommandExecutor } from "../bake-images.ts";
import type { PushOptions } from "../bake-image-push-types.ts";
import { runExactCandidateSmoke } from "./application-image-smoke.ts";

const infrastructureImageTargets = new Set(INFRASTRUCTURE_IMAGE_TARGETS);

export function candidateIdentity(options: PushOptions): string {
  if (options.refresh === true && options.candidateId === undefined)
    throw new Error("Refresh requires a unique candidate identity");
  const candidateId =
    options.candidateId ?? `${options.commit}-${options.buildNumber}`;
  if (!/^[A-Za-z0-9][\w.-]{0,117}$/u.test(candidateId))
    throw new Error("Invalid image candidate identity");
  return candidateId;
}

export function candidateSmoke(
  override:
    | ((
        target: string,
        candidate: string,
        contractHash: string,
      ) => Promise<void>)
    | undefined,
  executor: CommandExecutor,
  environment: Readonly<Record<string, string | undefined>>,
) {
  return (
    override ??
    (async (target: string, candidate: string, contractHash: string) =>
      infrastructureImageTargets.has(target)
        ? runExactInfrastructureSmoke(target, candidate, executor, environment)
        : runExactCandidateSmoke(
            { target, candidate, contractHash },
            executor,
            environment,
          ))
  );
}

/** Refreshes reuse a release number and must never retarget an existing tag. */
export async function publishStarlightTag(
  {
    name,
    candidate,
    buildNumber,
    refresh,
  }: { name: string; candidate: string; buildNumber: string; refresh: boolean },
  executor: CommandExecutor,
): Promise<void> {
  if (name !== "starlight-karma-bot" || refresh) return;
  const tag = await executor([
    "docker",
    "buildx",
    "imagetools",
    "create",
    "--tag",
    `docker.io/shepherdjerred/${name}:2.0.0-${buildNumber}`,
    candidate,
  ]);
  if (tag.exitCode !== 0) throw new Error(`Version tag failed for ${name}`);
}

/** Run the recipe's own smoke stage against the immutable published digest. */
export async function runExactInfrastructureSmoke(
  target: string,
  candidate: string,
  executor: CommandExecutor,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  if (!infrastructureImageTargets.has(target))
    throw new Error(`Unknown infrastructure smoke target ${target}`);
  if (!/@sha256:[a-f0-9]{64}$/u.test(candidate))
    throw new Error("Infrastructure smoke requires an immutable digest");
  const smokeEnvironment = {
    ...environment,
    PUSH_CACHE: "false",
    PUSH_IMAGES: "false",
  };
  const bakeInput = serializeBakeConfig(renderBakeConfig(smokeEnvironment));
  const code = await retryTransientBuildx(() =>
    executor(
      [
        "docker",
        "buildx",
        "bake",
        "-f",
        "-",
        "--progress=plain",
        "--builder",
        "ci",
        ...(target === "caddy-s3proxy" ? ["--no-cache"] : []),
        "--set",
        `${target}.target=smoke`,
        "--set",
        `${target}.args.SMOKE_SOURCE=${candidate}`,
        ...caddyfileEntitlementArguments(
          [target],
          environment["CADDYFILE_SMOKE_PATH"],
        ),
        target,
      ],
      smokeEnvironment,
      bakeInput,
    ),
  );
  if (code !== 0)
    throw new Error(
      `Exact-digest infrastructure smoke failed for ${target} (${candidate})`,
    );
}
