import type { CommandExecutor } from "../bake-images.ts";
import type { PushOptions } from "../bake-image-push-types.ts";
import { runExactCandidateSmoke } from "./application-image-smoke.ts";

export function candidateIdentity(options: PushOptions): string {
  const candidateId = `${options.commit}-${options.buildNumber}`;
  if (!/^[A-Za-z0-9][\w.-]{0,117}$/u.test(candidateId))
    throw new Error("Invalid image candidate identity");
  return candidateId;
}

export function candidateSmoke(
  executor: CommandExecutor,
  environment: Readonly<Record<string, string | undefined>>,
) {
  return (target: string, candidate: string, contractHash: string) =>
    runExactCandidateSmoke(
      { target, candidate, contractHash },
      executor,
      environment,
    );
}

export async function publishStarlightTag(
  {
    name,
    candidate,
    buildNumber,
  }: { name: string; candidate: string; buildNumber: string },
  executor: CommandExecutor,
): Promise<void> {
  if (name !== "starlight-karma-bot") return;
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
