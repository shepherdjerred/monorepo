import { describe, expect, test } from "vitest";
import type { DeploymentDetail } from "@shepherdjerred/delivery/contract";
import {
  CANDIDATE,
  STABLE,
  scoutPromotion,
  selections,
} from "./model-worker-fixture.ts";
import {
  workerAcceptanceMode,
  workerRoutingInput,
} from "./worker-acceptance.ts";
import {
  prepareDeliveryWorkerRollout,
  stepDeliveryWorkerRollout,
} from "./worker-rollout.ts";
import type { RolloutCommandRunner } from "#lib/worker-deployment-proofs.ts";
import { workerProofCommand } from "./worker-pool-fixture.ts";

const json = (value: unknown) => ({
  stdout: JSON.stringify(value),
  stderr: "",
});

/** `record` with the host of `buildId` retired to zero replicas in its frozen pool. */
function retired(record: DeploymentDetail, buildId: string) {
  const copy = structuredClone(record);
  for (const worker of copy.deployment.workerSnapshot?.versions ?? [])
    if (worker.buildId === buildId) {
      worker.replicas = 0;
      worker.retiredAt = "2026-10-31T00:00:00.000Z";
    }
  return copy;
}

const connection = { address: "temporal.test:7233" };

/** Scout's Temporal with prod on the stable worker and beta on a newer build. */
function routedScout() {
  const commands: string[][] = [];
  let current = STABLE;
  const run: RolloutCommandRunner = async (argv) => {
    const command = [...argv];
    commands.push(command);
    const proof = workerProofCommand(command, CANDIDATE);
    if (proof !== undefined) return proof;
    if (command[0] === "bun")
      return { stdout: "candidate proof passed", stderr: "" };
    if (command[1] === "prom")
      return json({
        status: "success",
        data: {
          resultType: "vector",
          result: [{ value: [1_788_000_000, "1"] }],
        },
      });
    if (command.includes("describe-version"))
      return json({
        BuildID: CANDIDATE,
        taskQueuesInfos: [{ name: "scout-prod", type: "workflow" }],
      });
    if (command.includes("describe")) {
      const name = command[command.indexOf("--name") + 1];
      return json({
        name,
        versionSummaries: [],
        routingConfig: {
          currentVersionBuildID:
            name === "scout-beta-workflows" ? "c".repeat(40) : current,
          rampingVersionBuildID: "",
          rampingVersionPercentage: 0,
          currentVersionChangedTime: "2026-11-08T05:00:00.000Z",
          rampingVersionChangedTime: "2026-11-08T05:00:00.000Z",
          rampingVersionPercentageChangedTime: "2026-11-08T05:00:00.000Z",
        },
      });
    }
    if (command.includes("set-current-version")) {
      current = CANDIDATE;
      return json({});
    }
    throw new Error(`Unexpected proof command: ${command.join(" ")}`);
  };
  return { run, commands, current: () => current };
}

describe("accepted worker restoration", () => {
  test("requires the exact accepted deployment, selection, image and retained host", () => {
    const { detail, restored } = selections();
    expect(workerRoutingInput(detail, restored).restored?.deployment.id).toBe(
      "accepted/prod",
    );
    expect(() => workerRoutingInput(detail, null)).toThrow(
      /previously accepted/u,
    );
    for (const change of [
      (record: DeploymentDetail) => {
        record.deployment.id = "other";
      },
      (record: DeploymentDetail) => {
        record.deployment.status = "failed";
      },
      (record: DeploymentDetail) => {
        record.deployment.finishedAt = null;
      },
      (record: DeploymentDetail) => {
        record.deployment.kind = "adopt-worker";
      },
      (record: DeploymentDetail) => {
        record.deployment.environmentId = "scout-for-lol/beta";
      },
      (record: DeploymentDetail) => {
        record.deployment.serviceId = "other";
      },
      (record: DeploymentDetail) => {
        record.deployment.versionSetRevisionId = "other";
      },
      (record: DeploymentDetail) => {
        record.deployment.pipelineRevisionId = "other";
      },
      (record: DeploymentDetail) => {
        record.deployment.configurationId = "other";
      },
      (record: DeploymentDetail) => {
        record.versionSet.id = "other";
      },
      (record: DeploymentDetail) => {
        record.pipeline.id = "other";
      },
      (record: DeploymentDetail) => {
        const image = record.versionSet.components["image:temporal-worker"];
        if (image) image.digest = `sha256:${"f".repeat(64)}`;
      },
      (record: DeploymentDetail) => {
        if (record.deployment.workerSnapshot)
          record.deployment.workerSnapshot.candidateBuildId = STABLE;
      },
      (record: DeploymentDetail) => {
        if (record.deployment.workerSnapshot)
          record.deployment.workerSnapshot.versions = [];
      },
    ]) {
      const invalid = structuredClone(restored);
      change(invalid);
      expect(() => workerRoutingInput(detail, invalid)).toThrow();
    }
    const promotion = structuredClone(detail);
    promotion.deployment.kind = "promote";
    expect(() => workerRoutingInput(promotion, restored)).toThrow(
      /Only a rollback/u,
    );
    promotion.deployment.restoredDeploymentId = null;
    expect(workerAcceptanceMode(promotion)).toBe("prerequisite");
  });

  test("freezes only live hosts of both pools and still refuses a retired restored host", () => {
    const { detail, restored } = selections();
    const input = workerRoutingInput(
      retired(detail, STABLE),
      retired(restored, STABLE),
    );
    for (const frozen of [input.detail, input.restored])
      expect(
        frozen?.deployment.workerSnapshot?.versions.map(
          (worker) => worker.buildId,
        ),
      ).toEqual([CANDIDATE]);
    expect(() =>
      workerRoutingInput(detail, retired(restored, CANDIDATE)),
    ).toThrow();
  });

  test("restores after beta advances while preserving image, replay, poller and canary checks", async () => {
    const { detail, restored } = selections();
    const input = workerRoutingInput(detail, restored);
    const { run, commands, current } = routedScout();
    const plan = await prepareDeliveryWorkerRollout(
      input.detail,
      connection,
      run,
      { candidate: run, restored: input.restored },
    );
    await stepDeliveryWorkerRollout(
      { ...input, plan, connection, action: "promote" },
      run,
    );
    await stepDeliveryWorkerRollout(
      { ...input, plan, connection, action: "verify" },
      run,
    );
    expect(current()).toBe(CANDIDATE);
    expect(
      commands.some((command) => command.includes("scout-beta-workflows")),
    ).toBe(false);
    expect(commands.some((command) => command.includes("test:workflows"))).toBe(
      false,
    );
    expect(
      commands.some((command) =>
        command.includes("replay:candidate-histories"),
      ),
    ).toBe(true);
    expect(commands.filter((command) => command[0] === "docker")).toHaveLength(
      2,
    );
    expect(
      commands.filter(
        (command) =>
          command.includes("scripts/run-canary.ts") ||
          command.some((part) => part.endsWith("/scripts/run-canary.ts")),
      ),
    ).toHaveLength(3);
    expect(commands.some((command) => command[1] === "prom")).toBe(true);
    const promotion = structuredClone(input.detail);
    promotion.deployment.kind = "promote";
    promotion.deployment.restoredDeploymentId = null;
    await expect(
      prepareDeliveryWorkerRollout(promotion, connection, run),
    ).rejects.toThrow(/scout-beta-workflows acceptance/u);
    expect(
      commands.some((command) => command.includes("scout-beta-workflows")),
    ).toBe(true);
  });
});

describe("promotion from a source that moved forward (M2)", () => {
  test("rests on the source's settled acceptance of the exact set and image", () => {
    const { detail, promoted } = scoutPromotion();
    const input = workerRoutingInput(detail, null, promoted);
    expect(workerAcceptanceMode(input.detail, input)).toBe("source-acceptance");
    // Without it the executor proves beta live, as before.
    const live = workerRoutingInput(detail, null);
    expect(live).not.toHaveProperty("promoted");
    expect(workerAcceptanceMode(live.detail, live)).toBe("prerequisite");
  });

  test.each<[string, (record: DeploymentDetail) => void]>([
    [
      "another environment",
      (record) => {
        record.deployment.environmentId = "scout-for-lol/prod";
      },
    ],
    [
      "another set revision",
      (record) => {
        record.deployment.versionSetRevisionId = "other";
      },
    ],
    [
      "a watched monitor",
      (record) => {
        record.deployment.monitorState = "watching";
      },
    ],
    [
      "an alarmed monitor",
      (record) => {
        record.deployment.monitorState = "alarmed";
      },
    ],
    [
      "a failed deployment",
      (record) => {
        record.deployment.status = "failed";
      },
    ],
    [
      "another image",
      (record) => {
        const image = record.versionSet.components["image:temporal-worker"];
        if (image) image.digest = `sha256:${"f".repeat(64)}`;
      },
    ],
    [
      "another candidate",
      (record) => {
        if (record.deployment.workerSnapshot)
          record.deployment.workerSnapshot.candidateBuildId = STABLE;
      },
    ],
  ])("refuses %s", (_name, change) => {
    const { detail, promoted } = scoutPromotion();
    change(promoted);
    expect(() => workerRoutingInput(detail, null, promoted)).toThrow(
      /source's settled acceptance|Promoted image lacks/u,
    );
  });

  test("a rollback never carries one", () => {
    const { detail, restored } = selections();
    const { promoted } = scoutPromotion();
    expect(() => workerRoutingInput(detail, restored, promoted)).toThrow(
      /one earlier acceptance/u,
    );
  });

  test("routes the candidate after beta advanced, and still fails without the acceptance", async () => {
    const { detail, promoted } = scoutPromotion();
    const input = workerRoutingInput(detail, null, promoted);
    const beta = routedScout();
    const plan = await prepareDeliveryWorkerRollout(
      input.detail,
      connection,
      beta.run,
      { candidate: beta.run, restored: null, promoted: input.promoted },
    );
    for (const action of ["promote", "verify"] as const)
      await stepDeliveryWorkerRollout(
        { ...input, plan, connection, action },
        beta.run,
      );
    expect(beta.current()).toBe(CANDIDATE);
    expect(
      beta.commands.some((command) => command.includes("scout-beta-workflows")),
    ).toBe(false);
    await expect(
      prepareDeliveryWorkerRollout(input.detail, connection, beta.run),
    ).rejects.toThrow(/scout-beta-workflows acceptance/u);
  });
});
