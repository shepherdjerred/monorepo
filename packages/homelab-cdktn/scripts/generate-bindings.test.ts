import { describe, expect, test } from "vitest";
import {
  buildCdktnGetEnvironment,
  resolvePinnedTofuExecutable,
} from "./generate-bindings.ts";

describe("resolvePinnedTofuExecutable", () => {
  test("prefers mise which tofu resolved from the package root", () => {
    const resolved = resolvePinnedTofuExecutable({
      cwd: String.raw`C:\repo\packages\homelab-cdktn`,
      runMiseWhich: () =>
        String.raw`C:\Users\Jerred\AppData\Local\mise\installs\opentofu\1.13.11\tofu.exe`,
      whichTofu: () =>
        String.raw`C:\Users\Jerred\AppData\Local\mise\shims\tofu.exe`,
    });
    expect(resolved).toBe(
      String.raw`C:\Users\Jerred\AppData\Local\mise\installs\opentofu\1.13.11\tofu.exe`,
    );
  });

  test("falls back to PATH lookup when mise is unavailable", () => {
    const resolved = resolvePinnedTofuExecutable({
      runMiseWhich: () => null,
      whichTofu: () => "/usr/local/bin/tofu",
    });
    expect(resolved).toBe("/usr/local/bin/tofu");
  });

  test("falls back to bare tofu when neither mise nor PATH resolves a binary", () => {
    const resolved = resolvePinnedTofuExecutable({
      runMiseWhich: () => null,
      whichTofu: () => null,
    });
    expect(resolved).toBe("tofu");
  });
});

describe("buildCdktnGetEnvironment", () => {
  test("prepends the pinned Windows tofu directory onto the existing Path key without duplicating PATH", () => {
    const tofuExe = String.raw`C:\Users\Jerred\AppData\Local\mise\installs\opentofu\1.13.11\tofu.exe`;
    const env = buildCdktnGetEnvironment(
      {
        Path: String.raw`C:\Users\Jerred\AppData\Local\mise\shims;C:\Windows\System32`,
        PATH: String.raw`C:\stale`,
        LOCALAPPDATA: String.raw`C:\Users\Jerred\AppData\Local`,
      },
      tofuExe,
      "win32",
    );
    expect(env["TERRAFORM_BINARY_NAME"]).toBe(tofuExe);
    expect(env["Path"]).toBe(
      String.raw`C:\Users\Jerred\AppData\Local\mise\installs\opentofu\1.13.11;C:\Users\Jerred\AppData\Local\mise\shims;C:\Windows\System32`,
    );
    expect(env["PATH"]).toBeUndefined();
    expect(env["CHECKPOINT_DISABLE"]).toBe("1");
    expect(env["CI"]).toBe("1");
  });

  test("prepends the pinned POSIX tofu directory onto PATH", () => {
    const tofuBin =
      "/Users/jerred/.local/share/mise/installs/opentofu/1.13.11/tofu";
    const env = buildCdktnGetEnvironment(
      { PATH: "/usr/bin:/bin" },
      tofuBin,
      "darwin",
    );
    expect(env["TERRAFORM_BINARY_NAME"]).toBe(tofuBin);
    expect(env["PATH"]).toBe(
      "/Users/jerred/.local/share/mise/installs/opentofu/1.13.11:/usr/bin:/bin",
    );
  });
});
