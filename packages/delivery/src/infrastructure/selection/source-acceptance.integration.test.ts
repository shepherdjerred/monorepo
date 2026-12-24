import { beforeEach, describe, expect, test } from "vitest";
import {
  acceptedDeployment,
  useDeliveryFixture,
} from "#testing/delivery-fixture.ts";
import { publishVerifiedSet } from "#testing/published-set.ts";
import { testExecutor, testOperator } from "#testing/seed.ts";
import { deliveryMetrics } from "#server/metrics.ts";
import { movedForwardRefusal } from "./source-acceptance.ts";

const SOURCE = "arcade/prod";
const TARGET = "arcade/canary";
const context = useDeliveryFixture();
type MonitorState = "settled" | "unmonitored" | "watching" | "alarmed";

beforeEach(async () => {
  await context.cluster.database.environment.create({
    data: {
      id: TARGET,
      serviceId: "arcade",
      name: "canary",
      pipelineRevisionId: "arcade/1",
      declaredConfigurationId: "config/1",
      promotionSourceEnvironmentId: SOURCE,
      automatic: true,
      approvalPolicy: "required",
    },
  });
});

function row(id: string) {
  return context.cluster.database.deployment.findUniqueOrThrow({
    where: { id },
  });
}

function environmentRow(id: string) {
  return context.cluster.database.environment.findUniqueOrThrow({
    where: { id },
  });
}

/** A main build that changes the server image composes the next automatic set. */
async function publishSet(number: number) {
  const { set } = await publishVerifiedSet(context, {
    requestId: `publish/${String(number)}`,
    serviceId: "arcade",
    pipelineNumber: number,
    sourceRevision: String(number).repeat(40),
    artifacts: [
      {
        id: `image/${String(number)}`,
        component: "server",
        kind: "image",
        uri: "docker.io/shepherdjerred/arcade",
        version: `1.0.${String(number)}`,
        digest: `sha256:${String(number).repeat(64)}`,
      },
    ],
  });
  return set.id;
}

async function monitor(deploymentId: string, state: MonitorState) {
  await context.cluster.database.deployment.update({
    where: { id: deploymentId },
    data: {
      monitorState: state,
      monitorSettledAt: state === "settled" ? new Date() : null,
      monitorAlarmedAt: state === "alarmed" ? new Date() : null,
    },
  });
}

/** The source accepts a set and its monitor reaches `state`. */
async function sourceAccepts(versionSetId: string, state: MonitorState) {
  const { id } = await acceptedDeployment(context, versionSetId);
  await monitor(id, state);
  return id;
}

async function finish(id: string) {
  const { versionSetRevisionId } = await row(id);
  await context.delivery.finish(
    id,
    {
      status: "succeeded",
      message: "Accepted",
      observedRevisionId: versionSetRevisionId,
      recoveryRequired: false,
      evidence: [
        { kind: "reconciliation", summary: "exact operation completed" },
        { kind: "acceptance", summary: "acceptance checks passed" },
      ],
    },
    testExecutor,
  );
}

async function sourceRollsBackTo(deploymentId: string) {
  const env = await environmentRow(SOURCE);
  const rollback = await context.delivery.createDeployment(
    {
      requestId: crypto.randomUUID(),
      environmentId: SOURCE,
      expectedGeneration: env.generation,
      kind: "rollback",
      selectionDeploymentId: deploymentId,
    },
    testOperator,
  );
  await context.delivery.claim(rollback.id, testExecutor);
  await finish(rollback.id);
  await monitor(rollback.id, "settled");
}

async function promote(approve = true) {
  const env = await environmentRow(TARGET);
  const promotion = await context.delivery.createDeployment(
    {
      requestId: crypto.randomUUID(),
      environmentId: TARGET,
      expectedGeneration: env.generation,
      kind: "promote",
      sourceEnvironmentId: SOURCE,
    },
    testOperator,
  );
  if (approve)
    await context.delivery.approve(
      promotion.id,
      { decision: "approve", reason: "reviewed" },
      testOperator,
    );
  return promotion.id;
}

function claim(id: string) {
  return context.delivery.claim(id, testExecutor);
}

async function expectStale(id: string, reason: RegExp) {
  await expect(claim(id)).rejects.toThrow(reason);
  expect(await row(id)).toMatchObject({
    status: "failed",
    startedAt: null,
    message: expect.stringMatching(/^Deployment inputs are stale: .*\(M2\)$/u),
  });
}

function reconcile(...environments: string[]) {
  return context.delivery.reconcile(environments, testExecutor);
}

function watchedMetric(source: boolean) {
  return `delivery_monitor_state{environment="${SOURCE}",state="watching",promotion_source="${String(source)}"} 1`;
}

describe("a promotion source finishes its watch first (D3)", () => {
  test("a watched source holds newer automatic releases, then takes only the newest", async () => {
    const accepted = await sourceAccepts(
      context.fixture.versionSet.id,
      "watching",
    );
    await publishSet(2);
    const held = await reconcile(SOURCE);
    expect(held.deployments).toEqual([]);
    expect(held.skipped).toEqual([
      {
        environmentId: SOURCE,
        reason: expect.stringMatching(
          /arcade\/prod is still watching .*arcade\/canary promotes once it settles.*\(D3\)/u,
        ),
      },
    ]);
    const newest = await publishSet(3);
    const stillHeld = await reconcile(SOURCE);
    expect(stillHeld.deployments).toEqual([]);

    await monitor(accepted, "settled");
    const { deployments } = await reconcile(SOURCE);
    expect(deployments).toHaveLength(1);
    expect(await row(deployments[0] ?? "")).toMatchObject({
      automatic: true,
      versionSetRevisionId: newest,
    });
    expect(
      await context.cluster.database.deployment.count({
        where: { environmentId: SOURCE },
      }),
    ).toBe(2);
  });

  test("a watched source reports no hold while no newer release waits", async () => {
    await sourceAccepts(context.fixture.versionSet.id, "watching");
    const result = await reconcile(SOURCE);
    expect(result.deployments).toEqual([]);
    expect(result.skipped).toBeUndefined();
  });

  test("the monitor metric names a source only while an active environment promotes from it", async () => {
    await sourceAccepts(context.fixture.versionSet.id, "watching");
    const metrics = await deliveryMetrics(context.cluster.database);
    expect(metrics).toContain(watchedMetric(true));
    // The dependent has accepted nothing, so it has no monitor state itself.
    expect(metrics).not.toContain(
      `delivery_monitor_state{environment="${TARGET}"`,
    );
    await context.cluster.database.environment.update({
      where: { id: TARGET },
      data: { lifecycle: "retired" },
    });
    expect(await deliveryMetrics(context.cluster.database)).toContain(
      watchedMetric(false),
    );
  });

  test("a watched source holds an automatic rebind", async () => {
    const accepted = await sourceAccepts(
      context.fixture.versionSet.id,
      "watching",
    );
    await context.cluster.database.configuration.create({
      data: { id: "config/2", content: { replicas: "3" } },
    });
    await context.cluster.database.environment.update({
      where: { id: SOURCE },
      data: { declaredConfigurationId: "config/2" },
    });
    const held = await reconcile(SOURCE);
    expect(held.deployments).toEqual([]);
    expect(held.skipped).toHaveLength(1);
    await monitor(accepted, "settled");
    const { deployments } = await reconcile(SOURCE);
    expect(await row(deployments[0] ?? "")).toMatchObject({ kind: "rebind" });
  });

  test("an operator start and a rollback are never held", async () => {
    const first = await sourceAccepts(context.fixture.versionSet.id, "settled");
    const second = await publishSet(2);
    await sourceAccepts(second, "watching");
    // `acceptedDeployment` is an operator's deploy over a watched acceptance.
    const third = await publishSet(3);
    await sourceAccepts(third, "watching");
    expect(await environmentRow(SOURCE)).toMatchObject({
      acceptedVersionSetRevisionId: third,
    });
    await sourceRollsBackTo(first);
    expect(await environmentRow(SOURCE)).toMatchObject({
      acceptedVersionSetRevisionId: context.fixture.versionSet.id,
    });
  });

  test("an alarm ends the hold: a newer set follows once the environment moved on", async () => {
    const accepted = await sourceAccepts(
      context.fixture.versionSet.id,
      "watching",
    );
    await publishSet(2);
    await monitor(accepted, "alarmed");
    // The alarmed selection itself holds the environment (W2), not the watch.
    const alarmed = await reconcile(SOURCE);
    expect(alarmed.skipped).toBeUndefined();
    await sourceRollsBackTo(accepted);
    // A rollback suppresses every set that existed when it was accepted.
    const newer = await publishSet(3);
    const { deployments } = await reconcile(SOURCE);
    expect(await row(deployments[0] ?? "")).toMatchObject({
      versionSetRevisionId: newer,
    });
  });

  test.each(["no active dependent", "no monitor"] as const)(
    "an environment with %s takes a newer release at once",
    async (reason) => {
      if (reason === "no active dependent")
        await context.cluster.database.environment.update({
          where: { id: TARGET },
          data: { lifecycle: "retired" },
        });
      await sourceAccepts(
        context.fixture.versionSet.id,
        reason === "no monitor" ? "unmonitored" : "watching",
      );
      const newer = await publishSet(2);
      const { deployments } = await reconcile(SOURCE);
      expect(await row(deployments[0] ?? "")).toMatchObject({
        versionSetRevisionId: newer,
      });
    },
  );
});

describe("an approved promotion outlives a source that moved forward (M2)", () => {
  test.each([
    ["settled", "watching"],
    ["settled", "alarmed"],
    ["unmonitored", "settled"],
  ] as const)(
    "a %s acceptance is admitted after a newer one is %s",
    async (state, newerState) => {
      const accepted = await sourceAccepts(
        context.fixture.versionSet.id,
        state,
      );
      const promotion = await promote();
      const second = await publishSet(2);
      await sourceAccepts(second, newerState);
      const claimed = await claim(promotion);
      expect(claimed).toMatchObject({
        deployment: {
          status: "running",
          versionSetRevisionId: context.fixture.versionSet.id,
        },
        promotedAcceptanceId: accepted,
      });
    },
  );

  test("a promotion whose source still accepts its set names no earlier acceptance", async () => {
    await sourceAccepts(context.fixture.versionSet.id, "settled");
    expect(await claim(await promote())).toMatchObject({
      deployment: { status: "running" },
      promotedAcceptanceId: null,
    });
  });

  test("an unapproved promotion is still refused", async () => {
    await context.cluster.database.environment.update({
      where: { id: TARGET },
      data: { approvalPolicy: "none" },
    });
    await sourceAccepts(context.fixture.versionSet.id, "settled");
    const promotion = await promote(false);
    await sourceAccepts(await publishSet(2), "settled");
    await expectStale(
      promotion,
      /set revision is not arcade\/prod's accepted selection; request a new deployment/u,
    );
  });

  test("a source that rolled back past the set refuses it, also after it moves forward again", async () => {
    const first = await sourceAccepts(context.fixture.versionSet.id, "settled");
    await sourceAccepts(await publishSet(2), "settled");
    const promotion = await promote();
    await sourceRollsBackTo(first);
    await sourceAccepts(await publishSet(3), "settled");
    await expectStale(promotion, /rolled back past it to/u);
  });

  test("a set whose own monitor alarmed in the source is refused", async () => {
    const accepted = await sourceAccepts(
      context.fixture.versionSet.id,
      "settled",
    );
    const promotion = await promote();
    await monitor(accepted, "alarmed");
    await sourceAccepts(await publishSet(2), "settled");
    await expectStale(promotion, /its monitor alarmed in arcade\/prod/u);
  });

  test("a set the source replaced before it settled is refused", async () => {
    const accepted = await sourceAccepts(
      context.fixture.versionSet.id,
      "settled",
    );
    const promotion = await promote();
    await monitor(accepted, "watching");
    await sourceAccepts(await publishSet(2), "settled");
    await expectStale(promotion, /replaced it before its monitor settled/u);
  });

  test("a set the source never accepted is refused", async () => {
    const never = await publishSet(2);
    await sourceAccepts(await publishSet(3), "settled");
    expect(
      await movedForwardRefusal(context.cluster.database, SOURCE, never),
    ).toBe("arcade/prod never accepted this set");
  });

  test("a changed promotion edge is refused", async () => {
    await sourceAccepts(context.fixture.versionSet.id, "settled");
    const promotion = await promote();
    await sourceAccepts(await publishSet(2), "settled");
    await context.cluster.database.environment.update({
      where: { id: TARGET },
      data: { promotionSourceEnvironmentId: null },
    });
    await expect(claim(promotion)).rejects.toThrow(
      /arcade\/canary no longer promotes from arcade\/prod/u,
    );
  });

  test("the environment never goes back to an older set than it accepts", async () => {
    const first = await sourceAccepts(context.fixture.versionSet.id, "settled");
    await sourceAccepts(await publishSet(2), "settled");
    const newer = await promote();
    await claim(newer);
    await finish(newer);
    // The source rolls back, so the promotion offers the older set, and then
    // moves forward again before the promotion is admitted.
    await sourceRollsBackTo(first);
    const older = await promote();
    await sourceAccepts(await publishSet(3), "settled");
    await expectStale(older, /arcade\/canary already accepts a newer set/u);
  });
});

/** The automatic promotions one dispatch tick requests. */
async function offered() {
  const { deployments } = await reconcile(TARGET);
  return deployments;
}

describe("one promotion at a time (D3)", () => {
  test("an undecided promotion stays offered until the source's newer set settles", async () => {
    await sourceAccepts(context.fixture.versionSet.id, "settled");
    const [first = ""] = await offered();
    const second = await publishSet(2);
    const replacement = await sourceAccepts(second, "watching");
    expect(await offered()).toEqual([]);
    expect(await row(first)).toMatchObject({ status: "awaiting_approval" });

    await monitor(replacement, "settled");
    const [next = ""] = await offered();
    expect(await row(first)).toMatchObject({ status: "canceled" });
    expect(await row(next)).toMatchObject({
      status: "awaiting_approval",
      versionSetRevisionId: second,
    });
  });

  test("an undecided promotion the source rolled back past is withdrawn at once", async () => {
    const first = await sourceAccepts(context.fixture.versionSet.id, "settled");
    await sourceAccepts(await publishSet(2), "settled");
    const [undecided = ""] = await offered();
    await sourceRollsBackTo(first);
    const { acceptedDeploymentId } = await environmentRow(SOURCE);
    await monitor(acceptedDeploymentId ?? "", "watching");
    await offered();
    expect(await row(undecided)).toMatchObject({ status: "canceled" });
  });

  test("an approved promotion is released before the newer one is offered", async () => {
    await sourceAccepts(context.fixture.versionSet.id, "settled");
    const [approved = ""] = await offered();
    await context.delivery.approve(
      approved,
      { decision: "approve", reason: "reviewed" },
      testOperator,
    );
    const second = await publishSet(2);
    await sourceAccepts(second, "settled");
    expect(await offered()).toEqual([]);
    await claim(approved);
    expect(await offered()).toEqual([]);
    await finish(approved);
    const [next = ""] = await offered();
    expect(await row(next)).toMatchObject({
      kind: "promote",
      versionSetRevisionId: second,
    });
  });
});
