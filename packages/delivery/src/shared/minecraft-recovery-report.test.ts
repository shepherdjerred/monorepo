import { expect, test } from "vitest";
import { parseMinecraftRecoveryReport } from "./minecraft-recovery-report.ts";

const digest = "f".repeat(64);

function report(routeNames: readonly string[]) {
  return {
    schemaVersion: 1,
    kind: "storm-preselection-recovery",
    requestId: "00112233-4455-4677-8899-aabbccddeeff",
    observedAt: "2026-12-11T00:00:00Z",
    journalSha256: digest,
    phase: "REOPENED",
    productionWriteAuthorized: false,
    originalReopened: true,
    helpersAbsent: true,
    copyAbsent: true,
    source: {
      serverUid: "server",
      resourceVersion: "1",
      templateSha256: digest,
      image: `docker.io/shepherdjerred/the-storm-server:test@sha256:${digest}`,
      claimUid: "claim",
      claimResourceVersion: "1",
      volumeName: "world",
      volumeUid: "volume",
      volumeResourceVersion: "1",
      volumeSource: { driver: "fixture", volumeHandle: "world" },
      replicas: 0,
    },
    pods: [],
    routes: routeNames.map((name) => ({
      name,
      uid: name,
      resourceVersion: "1",
      selectorSha256: digest,
    })),
    application: {
      uid: "application",
      resourceVersion: "1",
      sourceSha256: digest,
      operationPhase: "Succeeded",
    },
  };
}

test.each(["minecraft-tsmc-bluemap", "minecraft-tsmc-livemap"])(
  "retains the exact map route identity for %s",
  (map) => {
    const names = [
      "minecraft-tsmc",
      "minecraft-tsmc-bedrock",
      "minecraft-tsmc-rcon",
      map,
    ];
    expect(
      parseMinecraftRecoveryReport(report(names)).routes.map(
        ({ name }) => name,
      ),
    ).toEqual(names);
  },
);

test("refuses a report that substitutes the old and new map routes for two separate routes", () => {
  expect(() =>
    parseMinecraftRecoveryReport(
      report([
        "minecraft-tsmc",
        "minecraft-tsmc-bedrock",
        "minecraft-tsmc-bluemap",
        "minecraft-tsmc-livemap",
      ]),
    ),
  ).toThrow("Recovery must inspect each original TSMC route exactly once");
});
