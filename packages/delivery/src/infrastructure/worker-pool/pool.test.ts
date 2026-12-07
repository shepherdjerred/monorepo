import { describe, expect, test } from "vitest";
import { ArtifactVersionSchema } from "#shared/contract.ts";
import { workerArtifactIdentity } from "./pool.ts";

function centralArtifact(serviceId: string) {
  return ArtifactVersionSchema.parse({
    id: `artifact/${serviceId}`,
    buildId: "build/1",
    serviceId,
    component: "image:temporal-worker",
    kind: "image",
    uri: "docker.io/shepherdjerred/temporal-worker",
    digest: `sha256:${"a".repeat(64)}`,
    version: "2.0.0-1",
    sourceRevision: "a".repeat(40),
    createdAt: "2026-10-17T00:00:00.000Z",
    runtimeDigests: [],
    requires: {},
    origin: { kind: "first-party" },
  });
}

describe("workerArtifactIdentity central dual-acceptance", () => {
  test.each([
    ["temporal", "temporal", "temporal"],
    ["temporal", "temporal", "temporal-workers"],
    ["temporal", "temporal-workers", "temporal"],
    ["temporal", "temporal-workers", "temporal-workers"],
    ["temporal-workers", "temporal-workers", "temporal"],
    ["temporal-workers", "temporal-workers", "temporal-workers"],
  ] as const)(
    "accepts central serviceId %s, application %s with artifact serviceId %s",
    (envService, envApplication, artifactService) => {
      const identity = workerArtifactIdentity({
        environment: {
          id: `${envApplication}/prod`,
          serviceId: envService,
          application: envApplication,
        },
        target: "central",
        artifact: centralArtifact(artifactService),
      });
      expect(identity.environmentId).toBe(`${envApplication}/prod`);
      expect(identity.host.profile).toBe("central-workflows");
      expect(identity.host.application).toBe(envApplication);
    },
  );

  test.each([
    [
      "temporal-workers service targeting legacy temporal application",
      {
        id: "temporal/prod",
        serviceId: "temporal-workers",
        application: "temporal",
      },
      "temporal",
    ],
    [
      "foreign environment serviceId",
      { id: "arcade/prod", serviceId: "arcade", application: "arcade" },
      "temporal",
    ],
    [
      "foreign artifact serviceId",
      { id: "temporal/prod", serviceId: "temporal", application: "temporal" },
      "arcade",
    ],
  ])("rejects %s", (_label, environment, artifactService) => {
    expect(() =>
      workerArtifactIdentity({
        environment,
        target: "central",
        artifact: centralArtifact(artifactService),
      }),
    ).toThrow("ownership differ");
  });
});
