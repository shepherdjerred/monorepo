import { expect, test, vi } from "vitest";
import {
  createImageRefreshFreeze,
  imageRefreshServiceOwners,
} from "./image-refresh-freeze.ts";

const request = {
  requestId: "request",
  serviceId: "delivery",
  sourceRevision: "a".repeat(40),
  sourceCiUrl: "https://ci.example/repos/1/pipeline/42",
};
const runner = `docker.io/shepherdjerred/ci-base@sha256:${"b".repeat(64)}`;
const owners = {
  registry: "v2" as const,
  image: (name: string) => name,
  imageActive: () => true,
  chart: (name: string) => name,
  owns: () => true,
};
test("discovers distinct sorted active service owners", () => {
  expect(
    imageRefreshServiceOwners({
      targets: ["tracker", "delivery", "tracker"],
      owners,
    }),
  ).toEqual(["delivery", "tracker"]);
  expect(() =>
    imageRefreshServiceOwners({
      targets: ["tracker"],
      owners: { ...owners, imageActive: () => false },
    }),
  ).toThrow("no active service");
});
function artifact(name: string) {
  return {
    id: `artifact-${name}`,
    component: `image:${name}`,
    serviceId: name,
    kind: "image",
    uri: `docker.io/shepherdjerred/${name}`,
    digest: `sha256:${"c".repeat(64)}`,
    runtimeDigests: [],
    requires: {},
    version: "1",
    origin: { kind: "first-party" },
    buildId: "build",
    sourceRevision: "a".repeat(40),
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}
function options() {
  const latestQualifiedArtifact = vi.fn(
    async ({ serviceId }: { serviceId: string }) => artifact(serviceId),
  );
  return {
    sourceArtifact: latestQualifiedArtifact,
    latestQualifiedArtifact,
    repositoryId: 1,
    ciOrigin: "https://ci.example",
    approvedRunnerImage: runner,
    verifiedSourcePolicy: vi.fn(async () => ({
      targets: ["tracker", "delivery"],
      owners,
    })),
    verifySource: vi.fn(() => Promise.resolve()),
  };
}
test("freezes sorted source policy targets and independently qualified originals", async () => {
  const input = options();
  const frozen = await createImageRefreshFreeze(input)(request);
  expect(frozen).toMatchObject({
    sourcePipelineNumber: 42,
    runnerImage: runner,
    catalogV2: true,
    targets: ["delivery"],
  });
  expect(frozen.originalArtifacts.map((entry) => entry.component)).toEqual([
    "image:delivery",
  ]);
  expect(input.verifySource).toHaveBeenCalledWith(request);
  expect(input.sourceArtifact).toHaveBeenCalledWith(
    { serviceId: "delivery", component: "image:delivery", kind: "image" },
    42,
    request.sourceRevision,
  );
  expect(input.sourceArtifact).toHaveBeenCalledTimes(1);
});
test("rejects policy duplicates and wrong-origin originals", async () => {
  const duplicate = options();
  duplicate.verifiedSourcePolicy.mockResolvedValue({
    targets: ["delivery", "delivery"],
    owners,
  });
  await expect(createImageRefreshFreeze(duplicate)(request)).rejects.toThrow();
  const mismatch = options();
  mismatch.latestQualifiedArtifact.mockResolvedValue({
    ...artifact("delivery"),
    uri: "docker.io/other/forged",
  });
  await expect(createImageRefreshFreeze(mismatch)(request)).rejects.toThrow();
  await expect(
    createImageRefreshFreeze(options())({ ...request, serviceId: "unknown" }),
  ).rejects.toThrow();
});
