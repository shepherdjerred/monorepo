import { Registry } from "prom-client";
import { describe, expect, test } from "vitest";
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
function buildFlagsService() {
  const store = FlagStore.open(":memory:");
  store.seedDocuments(driftedDocuments(), { kind: "system", id: "seed" });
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
      'scout-riot-budget-mode: expected default "observe", got "block"',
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
      'feature_flag_inventory_observed_timestamp_seconds{deployment="justin/prod"}',
    );
    expect(metricsText).toContain(
      'feature_flag_inventory_observed_timestamp_seconds{deployment="storm/prod"}',
    );
    expect(metricsText).not.toContain('deployment="justin/beta"');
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
