import type { ConfigSource } from "@shepherdjerred/config/source.ts";
import { describe, expect, test } from "vitest";
import {
  createClusterBehaviorConfig,
  readClusterRuntimeSettings,
} from "#server/cluster-flags.ts";

function memoryFlagSource(values: Record<string, unknown>): ConfigSource {
  return {
    name: "flag",
    get: (names) => {
      const flagName = names.flag ?? names.key;
      return Promise.resolve(
        flagName in values ? { value: values[flagName] } : undefined,
      );
    },
  };
}

describe("cluster browser feature-flag config", () => {
  test("resolves safe production defaults when flag source is disabled", async () => {
    const cfg = createClusterBehaviorConfig({ disabled: true });
    const mode = await cfg.get("idpiMode");
    expect(mode.value).toBe("untrusted-external");
    expect(mode.source).toBe("default");

    const settings = await readClusterRuntimeSettings({ disabled: true });
    expect(settings).toEqual({
      idpiMode: "untrusted-external",
      useXvfbForStealth: true,
      maxEphemeralContexts: 16,
      maxPersistentBrowsers: 8,
      failureReportsEnabled: true,
    });
  });

  test("honors explicit false and overrides from flag source with provenance", async () => {
    const flagSource = memoryFlagSource({
      "browser-stealth-xvfb-enabled": false,
      "browser-failure-reports-enabled": false,
      "browser-idpi-block-mode": "strict-all",
      "browser-pool-max-ephemeral-contexts": 8,
      "browser-pool-max-persistent-browsers": 2,
    });
    const cfg = createClusterBehaviorConfig({ flagSource });
    const xvfb = await cfg.get("useXvfbForStealth");
    expect(xvfb.value).toBe(false);
    expect(xvfb.source).toBe("flag");

    const settings = await readClusterRuntimeSettings({ flagSource });
    expect(settings).toEqual({
      idpiMode: "strict-all",
      useXvfbForStealth: false,
      maxEphemeralContexts: 8,
      maxPersistentBrowsers: 2,
      failureReportsEnabled: false,
    });
  });

  test("falls through to default when flag source throws", async () => {
    const failingSource: ConfigSource = {
      name: "flag",
      get: () => Promise.reject(new Error("flags unreachable")),
    };
    const settings = await readClusterRuntimeSettings({
      flagSource: failingSource,
    });
    expect(settings.idpiMode).toBe("untrusted-external");
    expect(settings.useXvfbForStealth).toBe(true);
  });

  test("throws on present invalid flag value", async () => {
    const badSource = memoryFlagSource({
      "browser-idpi-block-mode": "invalid-mode",
    });
    await expect(
      readClusterRuntimeSettings({ flagSource: badSource }),
    ).rejects.toThrow();
  });
});
