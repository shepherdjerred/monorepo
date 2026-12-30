import { Registry } from "prom-client";
import { describe, expect, test } from "vitest";
import { z } from "zod/v4";
import type { AlertmanagerAlert } from "#lib/alertmanager.ts";
import { createFlagInventoryMetrics } from "#observability/metrics-flags.ts";
import { flagDeployments } from "@shepherdjerred/feature-flags/deployments.ts";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { projectDeploymentFlags } from "@shepherdjerred/feature-flags/project-deployment.ts";
import { createFlagsServer } from "@shepherdjerred/flags/app.ts";
import { FlagStore } from "@shepherdjerred/flags/store.ts";
import {
  checkFlagInventory,
  reconcileFlagsInventory,
  type FlagsFetch,
} from "./flag-inventory-sync.ts";

/** The drift each deployment starts with, by deployment id. */
const DRIFT: Readonly<
  Record<string, (flags: readonly FlagValue[]) => FlagValue[]>
> = {
  // A retired key that is still live.
  "scout/beta": (flags) => [
    ...flags,
    {
      type: "boolean",
      key: "ai_reviews_enabled",
      default: false,
      rollouts: [],
    },
  ],
  // A declared key that is missing.
  "golink/prod": (flags) => flags.slice(1),
  // Drifted values, an invalid value and an undeclared key.
  "scout/prod": (flags) => [
    ...flags.map((flag) =>
      flag.key === "dares_enabled" && flag.type === "boolean"
        ? { ...flag, default: true }
        : flag.key === "scout-riot-budget-mode" && flag.type === "variant"
          ? { ...flag, value: "block" }
          : flag,
    ),
    {
      type: "boolean",
      key: "manual-extra-flag",
      default: true,
      rollouts: [],
    },
  ],
};

/** Each deployment's projected document, with the drift the test expects. */
function driftedDocuments(): { id: string; flags: FlagValue[] }[] {
  return flagDeployments.map((deployment) => {
    const flags = projectDeploymentFlags(deployment);
    return {
      id: deployment.id,
      flags: DRIFT[deployment.id]?.(flags) ?? [...flags],
    };
  });
}

/**
 * The real Flags management server over an in-memory store seeded with the
 * drifted documents; the activity's tRPC client talks to it through
 * `upstreamFetch`. Every request's credential and actor label is recorded.
 */
function buildFlagsService(documents = driftedDocuments()) {
  const store = FlagStore.open(":memory:");
  store.seedDocuments(documents, { kind: "system", id: "seed" });
  const { app } = createFlagsServer({
    store,
    auth: {
      machineToken: "machine-secret",
      operatorLogins: [],
      trustedProxyAddresses: [],
      publicOrigin: "https://flags.example.test",
    },
  });
  const authHeaders: (string | null)[] = [];
  const actorHeaders: (string | null)[] = [];
  const upstreamFetch: FlagsFetch = async (input, init) => {
    const request = new Request(
      input instanceof Request ? input.url : input.toString(),
      init,
    );
    authHeaders.push(request.headers.get("authorization"));
    actorHeaders.push(request.headers.get("x-flags-actor"));
    return app.request(request);
  };
  return { store, authHeaders, actorHeaders, upstreamFetch };
}

type RefusedIssue = {
  key: string;
  path: string;
  message: string;
  code?: "undeclared";
};

/** Runs one sync for scout/beta, whose document lacks its first two flags. */
function reconcileRefusing(refuse: (body: string) => RefusedIssue[]) {
  const deployment = flagDeployments.find((entry) => entry.id === "scout/beta");
  if (deployment === undefined) throw new Error("scout/beta is not declared");
  const flags = projectDeploymentFlags(deployment);
  const fake = buildFlagsService(
    driftedDocuments().map((document) =>
      document.id === deployment.id
        ? { id: document.id, flags: flags.slice(2) }
        : document,
    ),
  );
  const registry = new Registry();
  const metrics = createFlagInventoryMetrics(registry);
  const run = () =>
    reconcileFlagsInventory({
      url: "https://flags.example.test",
      token: "machine-secret",
      alertmanagerUrl: "https://alertmanager.example.test",
      deployments: [deployment],
      upstreamFetch: async (input, init) => {
        const request = new Request(
          input instanceof Request ? input.url : input.toString(),
          init,
        );
        if (request.url.includes("deployments.createMissing")) {
          const issues = refuse(await request.clone().text());
          if (issues.length > 0) {
            return Response.json({
              result: { data: { kind: "invalid", issues } },
            });
          }
        }
        return fake.upstreamFetch(input, init);
      },
      metrics,
      postAlerts: () => Promise.resolve(),
    });
  return { fake, registry, run };
}

/** The two flags `reconcileRefusing` leaves out of the live document. */
function absentKeys(): [string, string] {
  const deployment = flagDeployments.find((entry) => entry.id === "scout/beta");
  if (deployment === undefined) throw new Error("scout/beta is not declared");
  const [first, second] = projectDeploymentFlags(deployment);
  if (first === undefined || second === undefined) {
    throw new Error("scout/beta declares fewer than two flags");
  }
  return [first.key, second.key];
}

function skewDeploymentPair() {
  const antispam = flagDeployments.find(
    (entry) => entry.id === "antispam/prod",
  );
  const golink = flagDeployments.find((entry) => entry.id === "golink/prod");
  if (antispam === undefined || golink === undefined) {
    throw new Error("expected antispam/prod and golink/prod deployments");
  }
  return { antispam, golink };
}

describe("Flags server running a different build", () => {
  test("creates the flags the server knows and reports the rest as pending", async () => {
    const [unknown, known] = absentKeys();
    let refusing = true;
    const { fake, registry, run } = reconcileRefusing((body) =>
      refusing && body.includes(`"${unknown}"`)
        ? [{ key: unknown, path: "", message: "x", code: "undeclared" }]
        : [],
    );

    const [skewed] = await run();
    expect(skewed?.createdFlags).toEqual([known]);
    expect(skewed?.pendingFlags).toEqual([unknown]);
    expect(fake.store.flag("scout/beta", known)).toBeDefined();
    expect(fake.store.flag("scout/beta", unknown)).toBeUndefined();
    const series = `feature_flag_inventory_pending{deployment="scout/beta",flag="${unknown}"} 1`;
    expect(await registry.metrics()).toContain(series);

    // The server catches up: the flag is created and the series disappears.
    refusing = false;
    const [caughtUp] = await run();
    expect(caughtUp?.createdFlags).toEqual([unknown]);
    expect(caughtUp?.pendingFlags).toEqual([]);
    expect(await registry.metrics()).not.toContain(series);
  });

  test("still fails when any refused flag has another problem", async () => {
    const [unknown, known] = absentKeys();
    const { fake, run } = reconcileRefusing(() => [
      { key: unknown, path: "", message: "x", code: "undeclared" },
      { key: known, path: "", message: "wrong type" },
    ]);
    await expect(run()).rejects.toThrow(/wrong type/);
    expect(fake.store.flag("scout/beta", known)).toBeUndefined();
  });

  test("skips a deployment omitted from diff during build skew without failing healthy deployments", async () => {
    const { antispam, golink } = skewDeploymentPair();
    const fake = buildFlagsService();
    const registry = new Registry();
    const metrics = createFlagInventoryMetrics(registry);
    const postedAlerts: AlertmanagerAlert[] = [];
    let omitAntispam = true;

    const run = () =>
      reconcileFlagsInventory({
        url: "https://flags.example.test",
        token: "machine-secret",
        alertmanagerUrl: "https://alertmanager.example.test",
        deployments: [antispam, golink],
        upstreamFetch: async (input, init) => {
          const response = await fake.upstreamFetch(input, init);
          const url = input instanceof Request ? input.url : input.toString();
          if (omitAntispam && url.includes("/trpc/diff")) {
            const DiffEnvelopeSchema = z.object({
              result: z.object({
                data: z.object({
                  deployments: z.array(
                    z.looseObject({ id: z.string().min(1) }),
                  ),
                }),
              }),
            });
            const payload = DiffEnvelopeSchema.parse(await response.json());
            return Response.json({
              result: {
                data: {
                  deployments: payload.result.data.deployments.filter(
                    (entry) => entry.id !== antispam.id,
                  ),
                },
              },
            });
          }
          return response;
        },
        metrics,
        postAlerts: (alerts) => {
          postedAlerts.push(...alerts);
          return Promise.resolve();
        },
      });

    const skewed = await run();
    expect(skewed.map((entry) => entry.deployment)).toEqual(["golink/prod"]);
    expect(postedAlerts.map((alert) => alert.labels["deployment"])).toEqual([
      "golink/prod",
    ]);
    const antispamKeys = projectDeploymentFlags(antispam).map(
      (flag) => flag.key,
    );
    expect(antispamKeys.length).toBeGreaterThan(0);
    const skewedMetrics = await registry.metrics();
    for (const key of antispamKeys) {
      expect(skewedMetrics).toContain(
        `feature_flag_inventory_pending{deployment="antispam/prod",flag="${key}"} 1`,
      );
    }
    expect(skewedMetrics).toContain(
      'feature_flag_inventory_observed_timestamp_seconds{deployment="golink/prod"}',
    );

    // Once the Flags server rolls out and includes antispam/prod in diff,
    // pending series clear and antispam/prod is reconciled normally.
    omitAntispam = false;
    postedAlerts.length = 0;
    const caughtUp = await run();
    expect(caughtUp.map((entry) => entry.deployment)).toEqual([
      "antispam/prod",
      "golink/prod",
    ]);
    expect(postedAlerts.map((alert) => alert.labels["deployment"])).toEqual([
      "antispam/prod",
      "golink/prod",
    ]);
    const caughtUpMetrics = await registry.metrics();
    for (const key of antispamKeys) {
      expect(caughtUpMetrics).not.toContain(
        `feature_flag_inventory_pending{deployment="antispam/prod",flag="${key}"}`,
      );
    }
  });

  test("skips a deployment completely unknown to an older Flags server without failing other deployments", async () => {
    const { antispam, golink } = skewDeploymentPair();
    // Seed only non-antispam deployments so createMissing / get return NOT_FOUND ("unknown deployment")
    const fake = buildFlagsService(
      driftedDocuments().filter((doc) => doc.id !== antispam.id),
    );
    const registry = new Registry();
    const metrics = createFlagInventoryMetrics(registry);
    const postedAlerts: AlertmanagerAlert[] = [];

    const results = await reconcileFlagsInventory({
      url: "https://flags.example.test",
      token: "machine-secret",
      alertmanagerUrl: "https://alertmanager.example.test",
      deployments: [antispam, golink],
      upstreamFetch: async (input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.includes("/trpc/diff")) {
          return Response.json({
            result: {
              data: {
                deployments: [
                  {
                    id: golink.id,
                    revision: fake.store.document(golink.id)?.revision ?? 1,
                    missing: [],
                    extra: [],
                    drift: [],
                    invalid: [],
                  },
                ],
              },
            },
          });
        }
        return fake.upstreamFetch(input, init);
      },
      metrics,
      postAlerts: (alerts) => {
        postedAlerts.push(...alerts);
        return Promise.resolve();
      },
    });

    expect(results.map((entry) => entry.deployment)).toEqual(["golink/prod"]);
    expect(postedAlerts.map((alert) => alert.labels["deployment"])).toEqual([
      "golink/prod",
    ]);
    const metricsText = await registry.metrics();
    for (const flag of projectDeploymentFlags(antispam)) {
      expect(metricsText).toContain(
        `feature_flag_inventory_pending{deployment="antispam/prod",flag="${flag.key}"} 1`,
      );
    }
  });
});

describe("Flags inventory reconciler activity", () => {
  test("retires unused keys, creates missing keys, updates metrics for all active deployments, and posts drift alerts", async () => {
    const fake = buildFlagsService();
    const registry = new Registry();
    const metrics = createFlagInventoryMetrics(registry);
    const postedAlerts: AlertmanagerAlert[] = [];
    const fixedNow = new Date("2026-11-22T00:00:00.000Z");

    const results = await reconcileFlagsInventory({
      url: "https://flags.example.test",
      token: "machine-secret",
      alertmanagerUrl: "https://alertmanager.example.test",
      upstreamFetch: fake.upstreamFetch,
      metrics,
      postAlerts: (alerts) => {
        postedAlerts.push(...alerts);
        return Promise.resolve();
      },
      now: () => fixedNow,
    });

    expect(flagDeployments.length).toBeGreaterThan(0);
    expect(results).toHaveLength(flagDeployments.length);
    expect(
      fake.authHeaders.every((header) => header === "Bearer machine-secret"),
    ).toBe(true);
    expect(
      fake.actorHeaders.every(
        (header) => header === "temporal-flag-inventory-sync",
      ),
    ).toBe(true);

    const scoutBeta = results.find(
      (entry) => entry.deployment === "scout/beta",
    );
    expect(scoutBeta?.retiredFlags).toEqual(["ai_reviews_enabled"]);
    expect(scoutBeta?.missingFlags).toEqual([]);
    expect(scoutBeta?.extraFlags).toEqual([]);
    expect(scoutBeta?.contractMismatches).toEqual([]);

    const golinkProd = results.find(
      (entry) => entry.deployment === "golink/prod",
    );
    expect(golinkProd?.createdFlags).toEqual([
      "golink-dynamic-aliases-enabled",
    ]);
    expect(golinkProd?.missingFlags).toEqual([]);

    const scoutProd = results.find(
      (entry) => entry.deployment === "scout/prod",
    );
    expect(scoutProd?.extraFlags).toEqual(["manual-extra-flag"]);
    expect(scoutProd?.contractMismatches).toEqual([
      "dares_enabled: expected default false, got true",
      'scout-riot-budget-mode: expected default "enforce", got "block"',
      'scout-riot-budget-mode: live value "block" fails its value schema (Invalid option: expected one of "observe"|"enforce")',
    ]);

    expect(postedAlerts).toHaveLength(flagDeployments.length);
    const scoutProdAlert = postedAlerts.find(
      (alert) => alert.labels["deployment"] === "scout/prod",
    );
    const scoutBetaAlert = postedAlerts.find(
      (alert) => alert.labels["deployment"] === "scout/beta",
    );
    expect(scoutProdAlert?.labels["alertname"]).toBe("FlagsManagedFlagDrift");
    expect(scoutProdAlert?.endsAt).not.toBe(scoutProdAlert?.startsAt);
    expect(scoutBetaAlert?.endsAt).toBe(scoutBetaAlert?.startsAt);

    const metricsText = await registry.metrics();
    expect(metricsText).toContain(
      'feature_flag_inventory_observed_timestamp_seconds{deployment="golink/prod"}',
    );
    expect(metricsText).toContain(
      'feature_flag_inventory_observed_timestamp_seconds{deployment="storm/prod"}',
    );
  });

  test("requires FLAGS_URL and FLAGS_MACHINE_TOKEN in activity entrypoint", async () => {
    const previousUrl = Bun.env["FLAGS_URL"];
    const previousToken = Bun.env["FLAGS_MACHINE_TOKEN"];
    try {
      delete Bun.env["FLAGS_URL"];
      delete Bun.env["FLAGS_MACHINE_TOKEN"];
      await expect(checkFlagInventory()).rejects.toThrow(
        /FLAGS_URL is required/,
      );
    } finally {
      if (previousUrl !== undefined) Bun.env["FLAGS_URL"] = previousUrl;
      if (previousToken !== undefined) {
        Bun.env["FLAGS_MACHINE_TOKEN"] = previousToken;
      }
    }
  });
});
