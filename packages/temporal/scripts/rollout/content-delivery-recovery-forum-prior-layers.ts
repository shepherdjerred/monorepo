import {
  CoreV1Api,
  type KubeConfig,
  type V1Pod,
} from "@kubernetes/client-node";
import type { ArtifactVersion } from "@shepherdjerred/delivery/contract";
import { ociImageConfigurations } from "@shepherdjerred/ops-model/oci-image-configurations.ts";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { z } from "zod";
import { forumImageProvesRelease } from "#lib/delivery/content-recovery/forum-jobs.ts";
import type { RolloutCommandRunner } from "#lib/worker-deployment-proofs.ts";

const Digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);

const LayerConfiguration = z.object({
  os: z.literal("linux"),
  architecture: z.string(),
  config: z.looseObject({ Env: z.array(z.string()) }),
  rootfs: z.object({ type: z.literal("layers"), diff_ids: z.array(Digest) }),
  history: z.array(
    z.object({ created_by: z.string(), empty_layer: z.boolean().optional() }),
  ),
});

function imageConfigurations(raw: unknown) {
  const single = LayerConfiguration.safeParse(raw);
  return single.success
    ? [single.data]
    : Object.values(z.record(z.string(), LayerConfiguration).parse(raw));
}

function imageArchitectures(raw: unknown): string[] {
  return [
    ...new Set(imageConfigurations(raw).map((image) => image.architecture)),
  ].sort();
}

function assemblyLayers(raw: unknown, architecture: string) {
  const matches = imageConfigurations(raw).filter(
    (image) => image.architecture === architecture,
  );
  const image = matches[0];
  if (image === undefined || matches.length !== 1)
    throw new Error(
      "Forum image has no unique configuration for the native architecture",
    );
  const layers = image.history.filter((layer) => layer.empty_layer !== true);
  const path =
    /^COPY packages\/storm-forum \/opt\/storm-forum(?: # buildkit)?$/u;
  const indices = layers.flatMap((layer, index) =>
    path.test(layer.created_by) ? [index] : [],
  );
  const index = indices[0];
  if (
    index === undefined ||
    indices.length !== 1 ||
    layers.length !== image.rootfs.diff_ids.length
  )
    throw new Error(
      "Forum image lacks its uniquely paired packaged history layer",
    );
  return {
    index,
    commands: layers.map(({ created_by: createdBy }) => createdBy),
    diffIds: image.rootfs.diff_ids,
    runtimeConfig: {
      ...image.config,
      // Forum's build and source identifiers are labels for provenance.
      Env: image.config.Env.filter(
        (env) => !/^(?:VERSION|GIT_SHA)=/u.test(env),
      ),
    },
  };
}

async function compareAssemblyLayersForArchitecture(input: {
  architecture: string;
  candidateRaw: unknown;
  priorRaw: unknown;
  candidateImage: ArtifactVersion;
  priorImage: ArtifactVersion;
  command: RolloutCommandRunner;
}) {
  const candidate = assemblyLayers(input.candidateRaw, input.architecture);
  const prior = assemblyLayers(input.priorRaw, input.architecture);
  // A later filesystem layer could overwrite the packaged history.
  if (
    canonicalJson(candidate.diffIds.slice(candidate.index)) ===
    canonicalJson(prior.diffIds.slice(prior.index))
  )
    return;
  if (
    candidate.index !== prior.index ||
    canonicalJson(candidate.runtimeConfig) !==
      canonicalJson(prior.runtimeConfig) ||
    canonicalJson(candidate.commands) !== canonicalJson(prior.commands) ||
    canonicalJson(candidate.diffIds.slice(candidate.index + 1)) !==
      canonicalJson(prior.diffIds.slice(prior.index + 1))
  )
    throw new Error(
      "Forum successful repair init may have copied different packaged history",
    );
  const proof = await input.command([
    "python3",
    `${import.meta.dir}/verify_forum_assembly_layers.py`,
    input.architecture,
    JSON.stringify({
      images: [input.candidateImage, input.priorImage].map(
        ({ uri, digest }) => ({ uri, digest }),
      ),
      candidate: { commands: candidate.commands, diffIds: candidate.diffIds },
      prior: { diffIds: prior.diffIds },
    }),
  ]);
  if (proof.stdout.trim() !== "Forum assembly layers verified")
    throw new Error("Forum assembly layer comparison did not return proof");
}

async function readLinuxNodeArchitecture(
  core: CoreV1Api,
  name: string,
): Promise<string> {
  return z
    .object({
      status: z.object({
        nodeInfo: z.object({
          operatingSystem: z.literal("linux"),
          architecture: z.string().min(1),
        }),
      }),
    })
    .parse(await core.readNode({ name })).status.nodeInfo.architecture;
}

async function inspectForumImageConfig(
  image: ArtifactVersion,
  command: RolloutCommandRunner,
): Promise<unknown> {
  const inspected = await command([
    "docker",
    "buildx",
    "imagetools",
    "inspect",
    `${image.uri}@${image.digest}`,
    "--format",
    "{{json .Image}}",
  ]);
  const raw: unknown = JSON.parse(inspected.stdout);
  if (
    !forumImageProvesRelease(ociImageConfigurations(raw), image.sourceRevision)
  )
    throw new Error(
      "Forum assembly image lacks its source identity or reviewed ABI",
    );
  return raw;
}

export async function requireSameForumAssemblyLayers(
  config: KubeConfig,
  repaired: { pod?: V1Pod; image: ArtifactVersion },
  serving: { node: string; image: ArtifactVersion },
  command: RolloutCommandRunner,
) {
  const core = config.makeApiClient(CoreV1Api);
  const servingArch = await readLinuxNodeArchitecture(core, serving.node);
  const [candidateRaw, priorRaw] = await Promise.all([
    inspectForumImageConfig(repaired.image, command),
    inspectForumImageConfig(serving.image, command),
  ]);
  let architectures: string[];
  if (repaired.pod === undefined) {
    const candidateArchs = imageArchitectures(candidateRaw);
    const priorArchs = imageArchitectures(priorRaw);
    if (
      candidateArchs.length === 0 ||
      canonicalJson(candidateArchs) !== canonicalJson(priorArchs) ||
      !candidateArchs.includes(servingArch)
    )
      throw new Error(
        "Reaped Forum release image architectures differ from the accepted prior release",
      );
    architectures = candidateArchs;
  } else {
    const repairedArch = await readLinuxNodeArchitecture(
      core,
      z.string().min(1).parse(repaired.pod.spec?.nodeName),
    );
    if (repairedArch !== servingArch)
      throw new Error(
        "Forum repair and accepted web Pod ran on different native architectures",
      );
    architectures = [repairedArch];
  }
  for (const architecture of architectures) {
    await compareAssemblyLayersForArchitecture({
      architecture,
      candidateRaw,
      priorRaw,
      candidateImage: repaired.image,
      priorImage: serving.image,
      command,
    });
  }
}
