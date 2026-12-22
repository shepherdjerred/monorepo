import { expect, test } from "vitest";
import {
  ProtectedRefreshInputSchema,
  finalImageDigests,
  runProtectedImageRefresh,
  signedTargets,
} from "./protected-image-refresh.ts";
import type { ArtifactVersion } from "../../../packages/delivery/src/shared/contract.ts";
import type { CommandExecutor } from "../../../ci/scripts/images/bake-images.ts";
import { publicationOwners } from "../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import { signImageRefreshAttestation } from "../../../packages/delivery/src/shared/image-refresh/image-refresh-attestation.ts";
import { verifyFrozenIntent } from "../../../ci/ci-image/image-refresh-verifier.mjs";
import { generateKeyPairSync } from "node:crypto";

function original(name: string): ArtifactVersion {
  const owners = publicationOwners();
  return {
    id: `artifact-${name}`,
    component: `image:${name}`,
    serviceId: owners.image(name),
    buildId: `build-${name}`,
    sourceRevision: "a".repeat(40),
    createdAt: "2026-01-01T00:00:00.000Z",
    kind: "image",
    uri: `docker.io/shepherdjerred/${name}`,
    digest: `sha256:${"b".repeat(64)}`,
    runtimeDigests: [],
    requires: {},
    version: "1",
    origin: { kind: "first-party" },
  };
}

const input = {
  requestId: "9e580702-7169-4bc1-952b-e05ca38e6699",
  sourceRevision: "a".repeat(40),
  buildNumber: "1000001",
  originalArtifacts: [original("streambot")],
  targets: ["streambot"],
};
const mismatchExecutor: CommandExecutor = () =>
  Promise.resolve({ exitCode: 0, stdout: "b".repeat(40), stderr: "" });

test("final scan set includes retained images and rejects conflicting digests", () => {
  const retained = {
    id: "retained",
    component: "image:retained",
    serviceId: "retained",
    buildId: "build",
    sourceRevision: "a".repeat(40),
    createdAt: "2026-01-01T00:00:00.000Z",
    kind: "image",
    uri: "docker.io/shepherdjerred/retained",
    digest: `sha256:${"b".repeat(64)}`,
    runtimeDigests: [],
    requires: {},
    version: "1",
    origin: { kind: "first-party" },
  } satisfies ArtifactVersion;
  const freshDigest = `sha256:${"a".repeat(64)}`;
  const fresh = { "shepherdjerred/fresh": freshDigest };
  expect(finalImageDigests(fresh, [retained])).toEqual({
    ...fresh,
    "shepherdjerred/retained": retained.digest,
  });
  expect(() =>
    finalImageDigests({ "shepherdjerred/retained": freshDigest }, [retained]),
  ).toThrow("Conflicting final image digests");
});

test("signed server attestation produces the exact runner input", () => {
  const keys = generateKeyPairSync("ed25519");
  const payload = {
    version: 1 as const,
    intentId: input.requestId,
    sourceRevision: input.sourceRevision,
    sourceCiUrl: "https://ci.example/repos/1/pipeline/1",
    sourcePipelineNumber: 1,
    runnerImage: `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`,
    originalArtifacts: input.originalArtifacts,
    targets: input.targets,
    job: {
      namespace: "delivery-image-refresh-jobs" as const,
      name: "job",
      uid: "uid",
      specFingerprint: "c".repeat(64),
    },
    podUid: "pod-uid",
  };
  const signed = signImageRefreshAttestation(payload, keys.privateKey);
  const frozen = verifyFrozenIntent(
    signed,
    keys.publicKey.export({ type: "spki", format: "pem" }),
    { intentId: input.requestId, podUid: payload.podUid },
  );
  expect(ProtectedRefreshInputSchema.parse(frozen)).toEqual(input);
});

test("rejects target substitution before running any command", async () => {
  let ran = false;
  await expect(
    runProtectedImageRefresh(
      { ...input, targets: ["delivery"] },
      {
        executor: async () => {
          ran = true;
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      },
    ),
  ).rejects.toThrow("lacks its original image");
  expect(ran).toBe(false);
});

test.each([
  {
    name: "unknown target",
    targets: ["unknown-target"],
    artifacts: [original("streambot")],
    message: "Unknown signed image target",
  },
  {
    name: "missing original",
    targets: ["streambot"],
    artifacts: [],
    message: "lacks its original image",
  },
  {
    name: "extra original",
    targets: ["streambot"],
    artifacts: [original("streambot"), original("delivery")],
    message: "inventory differs",
  },
  {
    name: "duplicate target",
    targets: ["streambot", "streambot"],
    artifacts: [original("streambot")],
    message: "unique and sorted",
  },
  {
    name: "unsorted targets",
    targets: ["streambot", "media"],
    artifacts: [original("media"), original("streambot")],
    message: "unique and sorted",
  },
  {
    name: "mixed services",
    targets: ["delivery", "streambot"],
    artifacts: [original("delivery"), original("streambot")],
    message: "one service",
  },
  {
    name: "wrong owner",
    targets: ["streambot"],
    artifacts: [{ ...original("streambot"), serviceId: "delivery" }],
    message: "canonical owner",
  },
  {
    name: "duplicate original",
    targets: ["streambot"],
    artifacts: [original("streambot"), original("streambot")],
    message: "Duplicate image",
  },
])(
  "rejects $name before executing commands",
  async ({ targets, artifacts, message }) => {
    let ran = false;
    await expect(
      runProtectedImageRefresh(
        { ...input, targets, originalArtifacts: artifacts },
        {
          executor: () => {
            ran = true;
            return Promise.resolve({ exitCode: 0, stdout: "", stderr: "" });
          },
        },
      ),
    ).rejects.toThrow(message);
    expect(ran).toBe(false);
  },
);

test("rejects inactive recipes even when an original is provided", () => {
  const owners = publicationOwners();
  expect(() =>
    signedTargets(
      input,
      { ...owners, imageActive: () => false },
      new Map([["streambot", original("streambot")]]),
    ),
  ).toThrow("Inactive signed image target");
});

test("accepts a signed multi-image subset only when every target has the same owner", () => {
  const targets = ["media", "streambot"];
  const owners = publicationOwners();
  const sharedOwners = { ...owners, image: () => "shared-service" };
  const originals = new Map(
    targets.map((target) => [
      target,
      { ...original(target), serviceId: "shared-service" },
    ]),
  );
  expect(
    signedTargets(
      { ...input, targets, originalArtifacts: [...originals.values()] },
      sharedOwners,
      originals,
    ),
  ).toEqual(targets);
});

test("refuses a checkout that differs from the frozen source before building", async () => {
  let built = false;
  await expect(
    runProtectedImageRefresh(input, {
      executor: mismatchExecutor,
      prepareBuilder: () => {
        built = true;
        return Promise.resolve();
      },
    }),
  ).rejects.toThrow("frozen source");
  expect(built).toBe(false);
});

test("refresh uses frozen request identity and returns the direct build receipt", async () => {
  const executor: CommandExecutor = async (command) => ({
    exitCode: 0,
    stdout: command[0] === "git" ? input.sourceRevision : "contract-hash",
    stderr: "",
  });
  let options:
    | {
        refresh?: boolean;
        candidateId?: string;
        commit: string;
        targets: readonly string[];
      }
    | undefined;
  let smoked: readonly string[] = [];
  const result = await runProtectedImageRefresh(input, {
    executor,
    prepareBuilder: () => Promise.resolve(),
    smoke: (targets) => {
      smoked = targets;
      return Promise.resolve();
    },
    scan: (digests) =>
      Promise.resolve(
        Object.entries(digests).map(([image, digest]) => ({
          image,
          digest,
          platform: "linux/amd64" as const,
          osDetected: true,
          high: 1,
          critical: 0,
        })),
      ),
    push: async (args, dependencies) => {
      options = args;
      await dependencies?.writeDeliveryMetadata?.(
        { "shepherdjerred/streambot": `sha256:${"a".repeat(64)}` },
        [],
      );
    },
  });
  expect(options).toMatchObject({
    refresh: true,
    candidateId: input.requestId,
    commit: input.sourceRevision,
    targets: ["streambot"],
  });
  expect(smoked).toEqual(["streambot"]);
  expect(result).toMatchObject({
    requestId: input.requestId,
    sourceRevision: input.sourceRevision,
    digests: { "shepherdjerred/streambot": `sha256:${"a".repeat(64)}` },
  });
  expect(result.targets).toEqual(["streambot"]);
  expect(result.osScans).toEqual([
    {
      image: "shepherdjerred/streambot",
      digest: `sha256:${"a".repeat(64)}`,
      platform: "linux/amd64",
      osDetected: true,
      high: 1,
      critical: 0,
    },
  ]);
});
