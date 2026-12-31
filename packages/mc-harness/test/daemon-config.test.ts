import { describe, expect, it } from "vitest";
import { defineConfig } from "@shepherdjerred/config";
import { createEnvSource } from "@shepherdjerred/config/sources/env.ts";
import {
  DEFAULT_PROTECTED_REGIONS,
  kubeAccess,
  liveGuardConfig,
  MC_DAEMON_CONFIG_DEFINITION,
} from "#src/daemon/config.ts";

function configFrom(env: Record<string, string>) {
  return defineConfig({
    definition: MC_DAEMON_CONFIG_DEFINITION,
    sources: { env: createEnvSource(env) },
  });
}

describe("kube access", () => {
  it("impersonates from the operator context by default", async () => {
    expect(await kubeAccess(configFrom({}))).toEqual({
      context: "admin@torvalds",
      kubeconfig: undefined,
    });
  });

  it("uses a kubeconfig only when direct identity is chosen", async () => {
    const file = { MC_KUBE_CONFIG: "/secrets/mc.kubeconfig" };
    expect(
      await kubeAccess(
        configFrom({
          ...file,
          MC_KUBE_IDENTITY: "direct",
          MC_KUBE_CONTEXT: "mc-harness@torvalds",
        }),
      ),
    ).toEqual({
      context: "mc-harness@torvalds",
      kubeconfig: "/secrets/mc.kubeconfig",
    });
    await expect(kubeAccess(configFrom(file))).rejects.toThrow("only used");
    await expect(
      kubeAccess(configFrom({ MC_KUBE_IDENTITY: "direct" })),
    ).rejects.toThrow("needs mcKubeConfig");
    await expect(
      kubeAccess(
        configFrom({ MC_KUBE_IDENTITY: "direct", MC_KUBE_CONFIG: "rel" }),
      ),
    ).rejects.toThrow();
  });
});

describe("live guard config", () => {
  it("protects the Zombies settlement by default", async () => {
    const guard = await liveGuardConfig(configFrom({}));
    expect(guard.protectedRegions).toEqual(DEFAULT_PROTECTED_REGIONS);
    expect(guard.protectedRegions[0]?.box).toMatchObject({
      world: "world",
      min: { x: 1710, z: 2128 },
      max: { x: 1871, z: 2287 },
    });
    expect(guard.worlds).toContain("settlement");
    expect(guard.worlds).toContain("rustworks");
    for (const world of ["settlement", "rustworks"])
      expect(
        guard.protectedRegions.find((region) => region.box.world === world)
          ?.box,
      ).toMatchObject({ min: { y: -64 }, max: { y: 319 } });
  });

  it("reads protected regions as JSON from the environment", async () => {
    const regions = [
      {
        name: "spawn",
        box: {
          world: "world",
          min: { x: -16, y: 60, z: -16 },
          max: { x: 16, y: 90, z: 16 },
        },
      },
    ];
    const guard = await liveGuardConfig(
      configFrom({ MC_LIVE_PROTECTED_REGIONS: JSON.stringify(regions) }),
    );
    expect(guard.protectedRegions).toEqual(regions);
    expect(
      await liveGuardConfig(configFrom({ MC_LIVE_PROTECTED_REGIONS: "[]" })),
    ).toMatchObject({ protectedRegions: [] });
  });

  it("rejects a malformed protected region", async () => {
    await expect(
      liveGuardConfig(
        configFrom({ MC_LIVE_PROTECTED_REGIONS: '[{"name":"x"}]' }),
      ),
    ).rejects.toThrow();
  });
});
