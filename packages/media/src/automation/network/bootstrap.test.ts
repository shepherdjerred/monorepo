import { afterEach, expect, test } from "vitest";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { StaticProvider } from "@shepherdjerred/feature-flags/providers/static.ts";
import { createToggleableFlagProvider } from "#infrastructure/flags/flag-test-provider.ts";
import { createGates } from "./bootstrap.ts";

const environment = { FEATURE_FLAGS_MODE: "disabled" };
afterEach(shutdownFeatureFlags);

test.each([
  ["requests", "media-requests-enabled"],
  ["acquisition", "media-acquisition-enabled"],
  ["subtitleMaintenance", "media-subtitle-maintenance-enabled"],
  ["capacityObservation", "media-capacity-observation-enabled"],
  ["sourceCleanup", "media-source-cleanup-enabled"],
  ["quarantine", "media-quarantine-enabled"],
  ["purge", "media-purge-enabled"],
] as const)(
  "%s requires a fresh affirmative decision each time",
  async (name, key) => {
    const flags = createToggleableFlagProvider(key);
    await initFeatureFlags({ environment, provider: flags.provider });
    const allowed = createGates("production")[name];

    await expect(allowed()).resolves.toBe(true);
    flags.publish(false);
    await expect(allowed()).resolves.toBe(false);
    flags.publish(true);
    await expect(allowed()).resolves.toBe(true);
    flags.disconnect();
    await expect(allowed()).resolves.toBe(false);
    flags.publish(true);
    await expect(allowed()).resolves.toBe(true);
  },
);

test("a default, static value or missing flag cannot authorize acquisition", async () => {
  const { acquisition } = createGates("production");
  await initFeatureFlags({ environment });
  await expect(acquisition()).resolves.toBe(false);
  await shutdownFeatureFlags();
  await initFeatureFlags({
    environment,
    provider: new StaticProvider({ "media-acquisition-enabled": true }),
  });
  await expect(acquisition()).resolves.toBe(false);
  await shutdownFeatureFlags();
  const flags = createToggleableFlagProvider("media-requests-enabled");
  await initFeatureFlags({ environment, provider: flags.provider });
  await expect(acquisition()).resolves.toBe(false);
});

test("an invalid snapshot fails loudly and a corrected snapshot recovers", async () => {
  const flags = createToggleableFlagProvider("media-acquisition-enabled");
  await initFeatureFlags({ environment, provider: flags.provider });
  const { acquisition } = createGates("production");
  await expect(acquisition()).resolves.toBe(true);
  flags.publish("true");
  await expect(acquisition()).rejects.toMatchObject({
    name: "ConfigSourceFatalError",
  });
  flags.publish(true);
  await expect(acquisition()).resolves.toBe(true);
});

test("acquisitionStatus reads the cached snapshot without live Flags round-trips", async () => {
  const flags = createToggleableFlagProvider("media-acquisition-enabled");
  await initFeatureFlags({ environment, provider: flags.provider });
  const { acquisition, acquisitionStatus } = createGates("production");
  await expect(acquisitionStatus()).resolves.toBe(true);
  // Disconnect upstream Flags: read route keeps serving cached snapshot while
  // the write gate still requires a live fresh snapshot and fails closed.
  flags.disconnect();
  await expect(acquisitionStatus()).resolves.toBe(true);
  await expect(acquisition()).resolves.toBe(false);
});
