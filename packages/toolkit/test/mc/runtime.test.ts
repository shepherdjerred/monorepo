import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { RUNTIME_ROOT_ENV } from "@shepherdjerred/mc-harness/protocol/paths.ts";
import { assertRuntimeServes, resolveMcRuntime } from "#lib/mc/runtime.ts";

const noCheckout = () => Promise.resolve(null);
const refuseLookup = () => Promise.reject(new Error("looked for a checkout"));

describe("mc daemon runtime", () => {
  test("uses the checkout, and says how to run without one", async () => {
    expect(await resolveMcRuntime({}, () => Promise.resolve("/repo"))).toEqual({
      root: "/repo",
      liveOnly: false,
    });
    await expect(resolveMcRuntime({}, noCheckout)).rejects.toThrow(
      RUNTIME_ROOT_ENV,
    );
  });

  test("a deployed runtime never consults the working directory", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "mc-runtime-"));
    const real = path.join(dir, "real");
    const link = path.join(dir, "link");
    await mkdir(real);
    await symlink(real, link, "junction");
    const env = { [RUNTIME_ROOT_ENV]: link };
    expect(await resolveMcRuntime(env, refuseLookup)).toEqual({
      root: await realpath(real),
      liveOnly: true,
    });
    await rm(dir, { recursive: true, force: true });
    await expect(resolveMcRuntime(env, refuseLookup)).rejects.toThrow(
      "No mc daemon runtime is deployed",
    );
    await expect(
      resolveMcRuntime({ [RUNTIME_ROOT_ENV]: "relative" }, noCheckout),
    ).rejects.toThrow("absolute");
  });

  test("a live-only runtime refuses everything but live routes", () => {
    const runtime = { root: "/app/mc-runtime", liveOnly: true };
    for (const route of [
      "/live/status",
      "/live/journal?since=2026-01-01T00%3A00%3A00.000Z",
      "/targets/live/command",
      "/files/live/ls?path=logs",
    ]) {
      expect(() => {
        assertRuntimeServes(runtime, route);
      }).not.toThrow();
    }
    for (const route of [
      "/sandboxes",
      "/targets/sbx-000000/command",
      "/clients",
      "/playtests",
      "/targets/live/../sbx-000000/info",
    ]) {
      expect(() => {
        assertRuntimeServes(runtime, route);
      }).toThrow("need the monorepo checkout");
      expect(() => {
        assertRuntimeServes({ root: "/repo", liveOnly: false }, route);
      }).not.toThrow();
    }
  });
});
