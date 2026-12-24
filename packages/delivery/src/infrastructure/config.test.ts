import { afterEach, expect, test } from "vitest";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { BootstrapSchema, behaviorConfig } from "./config.ts";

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
