import { afterEach, expect, test, vi } from "vitest";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { FlagsProvider } from "@shepherdjerred/feature-flags/providers/flags.ts";
import {
  BootstrapSchema,
  DELIVERY_FRESH_SNAPSHOT_MAX_AGE_MS,
  behaviorConfig,
  createDeliveryRuntimeFlags,
} from "./config.ts";

afterEach(async () => {
  await shutdownFeatureFlags();
});

test("behavior defaults decode through the flag value registry", async () => {
  await initFeatureFlags({ environment: { FEATURE_FLAGS_MODE: "disabled" } });
  const config = behaviorConfig("prod");
  expect(await config.get("writesEnabled")).toEqual({
    value: false,
    source: "default",
  });
  for (const key of ["operatorLogins", "enrichmentSources"] as const) {
    expect(await config.get(key)).toEqual({ value: [], source: "default" });
  }
  expect(await config.get("executorConcurrency")).toEqual({
    value: 4,
    source: "default",
  });
  expect(await config.get("leaseSeconds")).toEqual({
    value: 900,
    source: "default",
  });
  expect(await config.get("rollbackWindowDays")).toEqual({
    value: 14,
    source: "default",
  });
});

const DATABASE_URL = "postgresql://localhost/delivery";
function credentials(...entries: { id: string; scopes: string[] }[]) {
  return JSON.stringify(
    entries.map(({ id, scopes }, index) => ({
      token: String(index).repeat(32),
      principal: { id, kind: "machine", scopes },
    })),
  );
}

function parse(value: string) {
  return BootstrapSchema.safeParse({
    DATABASE_URL,
    DELIVERY_MACHINE_CREDENTIALS: value,
  }).success;
}

test("an attestor identity holds one credential that only reads and attests (X13)", () => {
  expect(
    parse(
      credentials(
        { id: "delivery-executor", scopes: ["read", "execute"] },
        { id: "delivery-operator-attestor", scopes: ["read", "attest"] },
      ),
    ),
  ).toBe(true);
  // The same principal cannot attest under one token and execute under another.
  expect(
    parse(
      credentials(
        { id: "operator", scopes: ["read", "attest"] },
        { id: "operator", scopes: ["read", "execute"] },
      ),
    ),
  ).toBe(false);
  // Nor can one attestation credential deploy, publish or administer.
  for (const scope of ["deploy", "publish", "admin", "execute"])
    expect(
      parse(credentials({ id: "operator", scopes: ["read", "attest", scope] })),
    ).toBe(false);
});

test("createDeliveryRuntimeFlags keeps operational reads cached and bounds auth/write snapshot checks", async () => {
  vi.useFakeTimers();
  try {
    let calls = 0;
    let writesEnabled = true;
    let operatorLogins = ["operator@example.com"];
    const provider = new FlagsProvider({
      url: "https://flags.example.com",
      deployment: "delivery/prod",
      pollIntervalSeconds: 300,
      fetcher: () => {
        calls++;
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          headers: { get: () => null },
          json: () =>
            Promise.resolve({
              deployment: "delivery/prod",
              revision: calls,
              flags: [
                {
                  type: "boolean",
                  key: "delivery-writes-enabled",
                  default: writesEnabled,
                  rollouts: [],
                },
                {
                  type: "variant",
                  key: "delivery-operator-logins",
                  value: JSON.stringify(operatorLogins),
                },
                {
                  type: "variant",
                  key: "delivery-enrichment-sources",
                  value: JSON.stringify(["woodpecker", "argocd"]),
                },
                {
                  type: "variant",
                  key: "delivery-executor-concurrency",
                  value: "8",
                },
                {
                  type: "variant",
                  key: "delivery-lease-seconds",
                  value: "900",
                },
                {
                  type: "variant",
                  key: "delivery-rollback-window-days",
                  value: "14",
                },
                {
                  type: "boolean",
                  key: "delivery-self-heal-enabled",
                  default: true,
                  rollouts: [],
                },
              ],
            }),
        });
      },
    });
    await initFeatureFlags({
      provider,
      environment: { FEATURE_FLAGS_MODE: "disabled" },
    });
    expect(calls).toBe(1);

    const runtime = createDeliveryRuntimeFlags("production");

    // Operational/read flags never issue extra snapshot round-trips even after 60s.
    await vi.advanceTimersByTimeAsync(60_000);
    for (let i = 0; i < 10; i++) {
      await expect(runtime.policy.executorConcurrency()).resolves.toBe(8);
      await expect(runtime.policy.leaseSeconds()).resolves.toBe(900);
      await expect(runtime.policy.rollbackWindowDays()).resolves.toBe(14);
      await expect(runtime.policy.selfHealEnabled()).resolves.toBe(true);
      await expect(runtime.enabledSources()).resolves.toEqual([
        "woodpecker",
        "argocd",
      ]);
    }
    expect(calls).toBe(1);

    // Burst of writesEnabled + operatorLogins triggers ONE refresh after 60s, then reuses it within 5s.
    for (let i = 0; i < 10; i++) {
      await expect(runtime.writesEnabled()).resolves.toBe(true);
      await expect(runtime.operatorLogins()).resolves.toEqual([
        "operator@example.com",
      ]);
    }
    expect(calls).toBe(2);

    // After 5s, a revocation or write-pause is observed on the next check.
    writesEnabled = false;
    operatorLogins = [];
    await vi.advanceTimersByTimeAsync(DELIVERY_FRESH_SNAPSHOT_MAX_AGE_MS);
    await expect(runtime.writesEnabled()).resolves.toBe(false);
    await expect(runtime.operatorLogins()).resolves.toEqual([]);
    expect(calls).toBe(3);

    // Daily archive reclamation always forces a fresh snapshot check (maxAgeMs = 0).
    await expect(runtime.policy.reclaimWindowDays()).resolves.toBe(14);
    expect(calls).toBe(4);
  } finally {
    vi.useRealTimers();
  }
});
