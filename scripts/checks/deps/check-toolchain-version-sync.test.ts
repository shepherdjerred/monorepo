import path from "node:path";
import { describe, expect, test } from "vitest";
import { bunPinViolations } from "./bun-version-sync.ts";
import {
  extractArg,
  extractRustImageVersion,
  formatToolchainReport,
  GLOBAL_JSON_PATH,
  loadAndValidateToolchainSync,
  MACOS_DOCKERFILE,
  MISE_TOML_PATH,
  MiseToolsSchema,
  RUST_IMAGE_FILES,
  TEMPORAL_DOCKERFILE,
  validateToolchainVersionSync,
  WINDOWS_DOCKERFILE,
  type ToolchainSyncInputs,
} from "./check-toolchain-version-sync.ts";

const repoRoot = path.resolve(import.meta.dir, "../../..");

function validFixture(): ToolchainSyncInputs {
  return {
    miseConfig: {
      tools: {
        bun: "1.5.0",
        rust: "1.100.0",
        dotnet: "10.0.404",
        opentofu: "1.13.9",
        argocd: "3.6.2",
        gh: "2.105.0",
        lychee: "0.24.2",
        "aqua:temporalio/cli": "1.10.1",
        "github:theseus-rs/postgresql-binaries": {
          version: "18.7.0",
          strip_components: 1,
          bin_path: "bin",
        },
      },
    },
    globalJson: { sdk: { version: "10.0.404" } },
    macosDockerfile: "ARG RUST_VERSION=1.100.0\n",
    windowsDockerfile:
      "ARG RUST_VERSION=1.100.0\nARG DOTNET_SDK_VERSION=10.0.404\n",
    temporalDockerfile: [
      "ARG GH_CLI_VERSION=2.105.0",
      "ARG TOFU_VERSION=1.13.9",
      "ARG ARGOCD_CLI_VERSION=v3.6.2",
      "ARG TEMPORAL_CLI_VERSION=1.10.1",
      "ARG LYCHEE_VERSION=lychee-v0.24.2",
      "ARG POSTGRESQL_BINARIES_VERSION=18.7.0",
    ].join("\n"),
    rustImageFiles: Object.fromEntries(
      RUST_IMAGE_FILES.map((file) => [
        file,
        `FROM rust:1.100.0-bookworm@sha256:${"a".repeat(64)} AS rust-toolchain\n`,
      ]),
    ),
  };
}

describe("check-toolchain-version-sync", () => {
  test("every version source invalidates the cached gate", async () => {
    const config: unknown = Bun.JSONC.parse(
      await Bun.file(path.join(repoRoot, "turbo.json")).text(),
    );
    expect(config).toMatchObject({
      tasks: {
        "//#toolchain-version-sync": {
          inputs: expect.arrayContaining([
            MISE_TOML_PATH,
            GLOBAL_JSON_PATH,
            "mise.lock",
            "package.json",
            "packages/**/package.json",
            "scripts/package.json",
            "ci/**/*Dockerfile",
            "packages/**/*Dockerfile",
            "packages/dotfiles/private_dot_config/mise/config.toml",
            ".github/workflows/npm-publish.yml",
            "packages/toolkit/scripts/install-build.ts",
            "scripts/checks/deps/bun-version-sync.ts",
            MACOS_DOCKERFILE,
            WINDOWS_DOCKERFILE,
            TEMPORAL_DOCKERFILE,
            ...RUST_IMAGE_FILES,
          ]),
        },
      },
    });
  });

  test("catches independent drift of the package manager and patched types", () => {
    const pkg = JSON.stringify({
      packageManager: "bun@1.4.0",
      patchedDependencies: { "bun-types@1.4.2": "patches/types.patch" },
    });
    expect(bunPinViolations("package.json", pkg, "1.5.0")).toHaveLength(2);
    expect(
      bunPinViolations(
        "packages/demo/Dockerfile",
        "# FROM oven/bun:1.4.0",
        "1.5.0",
      ),
    ).toEqual([]);
    expect(
      bunPinViolations(
        "packages/demo/Dockerfile",
        "FROM oven/bun AS base",
        "1.5.0",
      ),
    ).toHaveLength(1);
  });

  test("passes on the live repository files", async () => {
    const { tools, violations } = await loadAndValidateToolchainSync(repoRoot);
    expect(violations).toEqual([]);
    const okReport = formatToolchainReport(tools, violations);
    expect(okReport.ok).toBe(true);
    expect(okReport.output).toContain(`argocd=${tools.argocd}`);
    expect(okReport.output).toContain(`bun=${tools.bun}`);
  });

  test("reports stale Bun types, including a matching range instead of the exact pin", () => {
    const pkg = JSON.stringify({
      dependencies: { "bun-types": "1.4.0" },
      devDependencies: { "@types/bun": "^1.5.0", other: "1.4.0" },
    });
    expect(
      bunPinViolations("packages/demo/package.json", pkg, "1.5.0"),
    ).toHaveLength(2);
  });

  test("checks every Bun image stage and keeps the slim tag distinct", () => {
    const file = "packages/demo/Dockerfile";
    const docker =
      "FROM oven/bun:1.5.0-slim@sha256:abc AS a\nFROM --platform=linux/amd64 oven/bun:1.4.0 AS b";
    expect(bunPinViolations(file, docker, "1.5.0")).toEqual([
      { file, message: "oven/bun 1.4.0 does not match .mise.toml bun 1.5.0" },
    ]);
  });

  test.each([
    ["mise.lock", '[[tools.bun]]\nversion = "1.4.0"'],
    [
      "packages/dotfiles/private_dot_config/mise/config.toml",
      '[tools]\nbun = "1.4.0"',
    ],
    [".github/workflows/npm-publish.yml", "  bun-version: 1.4.0"],
    ["scripts/misc/new-service-console.ts", '"@types/bun": "1.4.0"'],
    [
      "packages/toolkit/scripts/install-build.ts",
      'export const WINDOWS_LAUNCHER_COMPILER = "bun@1.4.0";',
    ],
  ])("detects Bun drift in %s", (file, source) => {
    expect(bunPinViolations(file, source, "1.5.0")).toHaveLength(1);
    expect(bunPinViolations(file, source, "1.4.0")).toEqual([]);
  });

  test("extracts numeric and prefixed ARG values", () => {
    const dockerfile =
      "ARG ARGOCD_CLI_VERSION=v3.6.2\nARG LYCHEE_VERSION=lychee-v0.24.2\nARG TOFU_VERSION=1.13.9\n";
    expect(extractArg(dockerfile, "ARGOCD_CLI_VERSION")).toBe("v3.6.2");
    expect(extractArg(dockerfile, "LYCHEE_VERSION")).toBe("lychee-v0.24.2");
    expect(extractArg(dockerfile, "TOFU_VERSION")).toBe("1.13.9");
    expect(extractArg(dockerfile, "MISSING_ARG")).toBeUndefined();
  });

  test("reports Argo CD and Temporal operator CLI version drift against .mise.toml", () => {
    const fixture = validFixture();
    fixture.temporalDockerfile = [
      "ARG GH_CLI_VERSION=2.104.0",
      "ARG TOFU_VERSION=1.13.8",
      "ARG ARGOCD_CLI_VERSION=v3.4.5",
      "ARG TEMPORAL_CLI_VERSION=1.9.0",
      "ARG LYCHEE_VERSION=lychee-v0.24.1",
      "ARG POSTGRESQL_BINARIES_VERSION=18.6.0",
    ].join("\n");

    const violations = validateToolchainVersionSync(fixture);
    const parsedTools = MiseToolsSchema.parse(fixture.miseConfig).tools;
    const failureReport = formatToolchainReport(parsedTools, violations);
    expect(failureReport.ok).toBe(false);
    expect(failureReport.output).toContain("6 violation(s) found.");
    expect(violations).toHaveLength(6);
    expect(violations).toContainEqual({
      file: TEMPORAL_DOCKERFILE,
      message:
        'ARG ARGOCD_CLI_VERSION=v3.4.5 does not match .mise.toml\'s argocd = "3.6.2" (expected v3.6.2)',
    });
    expect(violations.map((v) => v.message).join("\n")).toContain(
      "GH_CLI_VERSION=2.104.0",
    );
    expect(violations.map((v) => v.message).join("\n")).toContain(
      "TEMPORAL_CLI_VERSION=1.9.0",
    );
    expect(violations.map((v) => v.message).join("\n")).toContain(
      "LYCHEE_VERSION=lychee-v0.24.1",
    );
    expect(violations.map((v) => v.message).join("\n")).toContain(
      "POSTGRESQL_BINARIES_VERSION=18.6.0",
    );
  });

  test("reports missing or mismatched cross-compiler and global.json pins", () => {
    const fixture = validFixture();
    fixture.macosDockerfile = "FROM scratch\n";
    fixture.windowsDockerfile = "ARG RUST_VERSION=1.99.0\n";
    fixture.globalJson = { sdk: { version: "10.0.400" } };

    const violations = validateToolchainVersionSync(fixture);
    expect(violations).toContainEqual({
      file: MACOS_DOCKERFILE,
      message: "no ARG RUST_VERSION found",
    });
    expect(violations).toContainEqual({
      file: WINDOWS_DOCKERFILE,
      message:
        'ARG RUST_VERSION=1.99.0 does not match .mise.toml\'s rust = "1.100.0"',
    });
    expect(violations).toContainEqual({
      file: WINDOWS_DOCKERFILE,
      message: "no ARG DOTNET_SDK_VERSION found",
    });
    expect(violations).toContainEqual({
      file: GLOBAL_JSON_PATH,
      message:
        'sdk.version = "10.0.400" does not match .mise.toml\'s dotnet = "10.0.404"',
    });
  });

  test("reports drifted or unpinned Rust service base images", () => {
    const fixture = validFixture();
    fixture.rustImageFiles = {
      "packages/charts/Dockerfile": `FROM rust:1.99.0-bookworm@sha256:${"a".repeat(64)} AS rust-toolchain\n`,
      "scripts/misc/new-service/env.ts":
        'rustToolchain: "FROM rust:1.100.0-bookworm AS rust-toolchain"\n',
    };

    expect(
      extractRustImageVersion(
        `FROM rust:1.100.1-bookworm@sha256:${"b".repeat(64)} AS rust-toolchain`,
      ),
    ).toBe("1.100.1");

    const violations = validateToolchainVersionSync(fixture);
    expect(violations).toContainEqual({
      file: "packages/charts/Dockerfile",
      message:
        'FROM rust:1.99.0-bookworm does not match .mise.toml\'s rust = "1.100.0"',
    });
    expect(violations).toContainEqual({
      file: "scripts/misc/new-service/env.ts",
      message: "no digest-pinned FROM rust:<version>-bookworm@sha256:... found",
    });
  });
});
