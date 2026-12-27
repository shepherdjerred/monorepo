import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  localProviderBinaryName,
  localProviderDevBinaryName,
  localProviderPin,
  localProviderPins,
  localProvidersDevOverridesConfig,
  localProvidersInstallationConfig,
  pinnedGoVersion,
  prepareLocalProviders,
  prepareRegistryInitDirectory,
} from "./local-providers.ts";

async function writeExecutable(
  filePath: string,
  body: string,
  windowsBody: string,
): Promise<void> {
  const target = process.platform === "win32" ? `${filePath}.cmd` : filePath;
  await Bun.write(target, process.platform === "win32" ? windowsBody : body);
  await chmod(target, 0o755);
}

describe("local OpenTofu providers", () => {
  test("lists all pinned local providers and computes canonical binary names", async () => {
    const pins = await localProviderPins();
    expect(pins.length).toBeGreaterThan(0);
    const asuswrt = await localProviderPin("shepherdjerred/asuswrt");
    expect(asuswrt.localPackage).toBe("packages/terraform-provider-asuswrt");
    expect(localProviderBinaryName(asuswrt)).toBe(
      `terraform-provider-asuswrt_v${asuswrt.version}`,
    );
    await expect(
      localProviderPin("shepherdjerred/nonexistent"),
    ).rejects.toThrow("does not pin local provider shepherdjerred/nonexistent");
  });

  test("renders one sorted filesystem_mirror config covering multiple local providers", () => {
    const config = localProvidersInstallationConfig("/tmp/mirror", [
      "registry.opentofu.org/shepherdjerred/asuswrt",
      "registry.opentofu.org/shepherdjerred/apple",
      "registry.opentofu.org/shepherdjerred/apple",
    ]);
    expect(config).toContain(
      'include = ["registry.opentofu.org/shepherdjerred/apple", "registry.opentofu.org/shepherdjerred/asuswrt"]',
    );
    expect(config).toContain(
      'exclude = ["registry.opentofu.org/shepherdjerred/apple", "registry.opentofu.org/shepherdjerred/asuswrt"]',
    );
  });
});

describe("local OpenTofu provider dev_overrides", () => {
  test("renders sorted dev_overrides config alongside direct discovery", () => {
    const config = localProvidersDevOverridesConfig({
      "registry.opentofu.org/shepherdjerred/asuswrt": "/tmp/dev",
      "registry.opentofu.org/shepherdjerred/apple": "/tmp/dev",
    });
    expect(config).toBe(
      [
        "provider_installation {",
        "  dev_overrides {",
        '    "registry.opentofu.org/shepherdjerred/apple" = "/tmp/dev"',
        '    "registry.opentofu.org/shepherdjerred/asuswrt" = "/tmp/dev"',
        "  }",
        "  direct {}",
        "}",
        "",
      ].join("\n"),
    );
  });

  test("prepares a registry-only init directory without the local provider", async () => {
    const fixture = await mkdtemp(path.join(tmpdir(), "registry-init-test-"));
    let initDir: string | undefined;
    try {
      await Bun.write(
        path.join(fixture, "main.tf.json"),
        JSON.stringify({
          terraform: {
            required_version: ">= 1.11.0",
            required_providers: {
              apple: { source: "shepherdjerred/apple", version: "0.1.0" },
              onepassword: {
                source: "1password/onepassword",
                version: "3.4.1",
              },
            },
          },
          variable: {
            tofu_state_encryption_passphrase: { type: "string" },
          },
        }),
      );
      await Bun.write(
        path.join(fixture, ".terraform.lock.hcl"),
        'provider "registry.opentofu.org/1password/onepassword" {\n  version = "3.4.1"\n}\n',
      );
      const prepared = await prepareRegistryInitDirectory(
        fixture,
        "shepherdjerred/apple",
      );
      initDir = prepared.initDir;
      expect(prepared.hasRegistryProviders).toBe(true);
      expect(prepared.hasLockfile).toBe(true);
      const rendered = await Bun.file(
        path.join(initDir, "main.tf.json"),
      ).json();
      expect(rendered).toEqual({
        terraform: {
          required_version: ">= 1.11.0",
          required_providers: {
            onepassword: { source: "1password/onepassword", version: "3.4.1" },
          },
        },
        variable: {
          tofu_state_encryption_passphrase: { type: "string" },
        },
      });
      expect(
        await Bun.file(path.join(initDir, ".terraform.lock.hcl")).text(),
      ).toContain("1password/onepassword");
    } finally {
      if (initDir !== undefined) {
        await rm(initDir, { recursive: true, force: true });
      }
      await rm(fixture, { recursive: true, force: true });
    }
  });
});

describe("prepareLocalProviders staging", () => {
  test("stages multiple local providers into one shared filesystem mirror", async () => {
    const fixture = await mkdtemp(path.join(tmpdir(), "local-providers-test-"));
    let temporaryRoot: string | undefined;
    try {
      const binDir = path.join(fixture, "bin");
      const alphaPkg = path.join(fixture, "packages/terraform-provider-alpha");
      const betaPkg = path.join(fixture, "packages/terraform-provider-beta");
      await mkdir(binDir, { recursive: true });
      await mkdir(alphaPkg, { recursive: true });
      await mkdir(betaPkg, { recursive: true });
      const expectedGo = await pinnedGoVersion();
      await Bun.write(
        path.join(fixture, ".mise.toml"),
        `[tools]\ngo = "${expectedGo.replace(/^go/u, "")}"\n`,
      );
      const pinsFile = path.join(fixture, "provider-versions.json");
      await Bun.write(
        pinsFile,
        JSON.stringify({
          providers: [
            {
              registryUrl: "https://registry.opentofu.org",
              source: "shepherdjerred/alpha",
              version: "0.2.0",
              bindings: true,
              local: true,
              localPackage: "packages/terraform-provider-alpha",
            },
            {
              registryUrl: "https://registry.opentofu.org",
              source: "shepherdjerred/beta",
              version: "0.3.0",
              bindings: true,
              local: true,
              localPackage: "packages/terraform-provider-beta",
            },
          ],
        }),
      );
      await writeExecutable(
        path.join(binDir, "mise"),
        "#!/bin/sh\nexit 1\n",
        "@exit /b 1\r\n",
      );
      await writeExecutable(
        path.join(binDir, "go"),
        [
          "#!/bin/sh",
          `if [ "$1" = "env" ] && [ "$2" = "GOVERSION" ]; then echo "${expectedGo}"; exit 0; fi`,
          'if [ "$1" = "env" ] && [ "$2" = "GOOS" ]; then echo darwin; exit 0; fi',
          'if [ "$1" = "env" ] && [ "$2" = "GOARCH" ]; then echo arm64; exit 0; fi',
          'if [ "$1" = "build" ]; then',
          '  while [ "$#" -gt 0 ]; do',
          '    if [ "$1" = "-o" ]; then shift; printf "mock-provider" > "$1"; chmod 755 "$1"; exit 0; fi',
          "    shift",
          "  done",
          "fi",
          "exit 1",
          "",
        ].join("\n"),
        [
          "@echo off",
          `if "%~1 %~2"=="env GOVERSION" (echo ${expectedGo}& exit /b 0)`,
          'if "%~1 %~2"=="env GOOS" (echo windows& exit /b 0)',
          'if "%~1 %~2"=="env GOARCH" (echo amd64& exit /b 0)',
          'if not "%~1"=="build" exit /b 1',
          ":find_output",
          'if "%~1"=="" exit /b 1',
          'if "%~1"=="-o" (shift & goto write_output)',
          "shift",
          "goto find_output",
          ":write_output",
          '>"%~1" echo mock-provider',
          "exit /b 0",
          "",
        ].join("\r\n"),
      );

      const env: Record<string, string> = {
        PATH: `${binDir}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      };
      temporaryRoot = await prepareLocalProviders(env, {
        pinsFile,
        repoRoot: fixture,
      });

      const isWindows = process.platform === "win32";
      const platform = isWindows ? "windows_amd64" : "darwin_arm64";
      const suffix = isWindows ? ".exe" : "";
      expect(path.dirname(temporaryRoot)).toBe(path.resolve(tmpdir()));
      expect(env["TF_CLI_CONFIG_FILE"]).toBe(`${temporaryRoot}/tofu.tfrc`);
      const tfrc = await Bun.file(`${temporaryRoot}/tofu.tfrc`).text();
      expect(tfrc).toContain("registry.opentofu.org/shepherdjerred/alpha");
      expect(tfrc).toContain("registry.opentofu.org/shepherdjerred/beta");
      expect(
        await Bun.file(
          `${temporaryRoot}/mirror/registry.opentofu.org/shepherdjerred/alpha/0.2.0/${platform}/terraform-provider-alpha_v0.2.0${suffix}`,
        ).exists(),
      ).toBe(true);
      expect(
        await Bun.file(
          `${temporaryRoot}/mirror/registry.opentofu.org/shepherdjerred/beta/0.3.0/${platform}/terraform-provider-beta_v0.3.0${suffix}`,
        ).exists(),
      ).toBe(true);

      const devEnv: Record<string, string> = {
        PATH: `${binDir}${path.delimiter}/usr/bin${path.delimiter}/bin`,
      };
      const devRoot = await prepareLocalProviders(devEnv, {
        pinsFile,
        repoRoot: fixture,
        mode: "dev_overrides",
        alsoStageMirror: true,
      });
      try {
        expect(devEnv["TF_CLI_CONFIG_FILE"]).toBe(`${devRoot}/tofu.tfrc`);
        const devTfrc = await Bun.file(`${devRoot}/tofu.tfrc`).text();
        expect(devTfrc).toContain("dev_overrides");
        expect(devTfrc).toContain("direct {}");
        const mirrorTfrc = await Bun.file(`${devRoot}/tofu-mirror.tfrc`).text();
        expect(mirrorTfrc).toContain("filesystem_mirror");
        expect(mirrorTfrc).toContain(
          "registry.opentofu.org/shepherdjerred/alpha",
        );
        expect(
          await Bun.file(
            `${devRoot}/mirror/registry.opentofu.org/shepherdjerred/alpha/0.2.0/${platform}/terraform-provider-alpha_v0.2.0${suffix}`,
          ).exists(),
        ).toBe(true);
        expect(
          await Bun.file(
            path.join(
              devRoot,
              "dev",
              `${localProviderDevBinaryName({
                registryUrl: "https://registry.opentofu.org",
                source: "shepherdjerred/alpha",
                version: "0.2.0",
                local: true,
                localPackage: "packages/terraform-provider-alpha",
              })}${suffix}`,
            ),
          ).exists(),
        ).toBe(true);
      } finally {
        await rm(devRoot, { recursive: true, force: true });
      }
    } finally {
      if (temporaryRoot !== undefined) {
        await rm(temporaryRoot, { recursive: true, force: true });
      }
      await rm(fixture, { recursive: true, force: true });
    }
  }, 30_000);
});
