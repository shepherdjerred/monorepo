import { describe, expect, test } from "vitest";
import {
  APPLE_ENV_RELATIVE_PATH,
  APP_BUNDLE_NAME,
  buildReleasePlan,
  DEFAULT_TEAM_ID,
  hasAscApiKeyEnv,
  onePasswordEnvWrapCommand,
  OP_WRAPPER_RELATIVE_PATH,
  parseReleaseArgs,
} from "./release.ts";

describe("parseReleaseArgs", () => {
  test("defaults to Team 63ZAG7X889 and non-dry-run mode", () => {
    expect(parseReleaseArgs([], {})).toEqual({
      dryRun: false,
      skipBuild: false,
      skipReadiness: false,
      help: false,
      teamId: DEFAULT_TEAM_ID,
      onePasswordVault: "homelab",
    });
    expect(DEFAULT_TEAM_ID).toBe("63ZAG7X889");
  });

  test("parses dry-run, skip-build, team-id, and 1Password signing identity flags", () => {
    expect(
      parseReleaseArgs(
        [
          "--dry-run",
          "--skip-build",
          "--skip-readiness",
          "--team-id",
          "ABCDE12345",
          "--onepassword-vault",
          "custom-vault",
          "--onepassword-item",
          "dev-id-cert",
          "--onepassword-section",
          "certificate",
        ],
        {},
      ),
    ).toEqual({
      dryRun: true,
      skipBuild: true,
      skipReadiness: true,
      help: false,
      teamId: "ABCDE12345",
      onePasswordVault: "custom-vault",
      onePasswordItem: "dev-id-cert",
      onePasswordSection: "certificate",
    });
  });

  test("rejects malformed team IDs, missing values, and unknown flags", () => {
    expect(() => parseReleaseArgs(["--team-id", "bad"], {})).toThrow(
      /10-character team ID/,
    );
    expect(() => parseReleaseArgs(["--team-id"], {})).toThrow(
      /--team-id requires/,
    );
    expect(() => parseReleaseArgs(["--unknown"], {})).toThrow(
      /Unknown release argument/,
    );
  });
});

describe("1Password wrapper & release plan", () => {
  test("wraps commands with with-service-account.sh op run --env-file apple.env", () => {
    expect(
      onePasswordEnvWrapCommand("/repo", ["bun", "run", "mac:release"]),
    ).toEqual([
      `/repo/${OP_WRAPPER_RELATIVE_PATH}`,
      "op",
      "run",
      "--env-file",
      `/repo/${APPLE_ENV_RELATIVE_PATH}`,
      "--",
      "bun",
      "run",
      "mac:release",
    ]);
  });

  test("detects whether ASC API key env vars are populated", () => {
    expect(
      hasAscApiKeyEnv({
        ASC_KEY_ID: "K",
        ASC_ISSUER_ID: "I",
        ASC_PRIVATE_KEY: "P",
      }),
    ).toBe(true);
    expect(
      hasAscApiKeyEnv({
        ASC_KEY_ID: "K",
        ASC_ISSUER_ID: "",
        ASC_PRIVATE_KEY: "P",
      }),
    ).toBe(false);
  });

  test("builds a complete dry-run plan for Machine Vitals with Developer ID and asc notarization", () => {
    const plan = buildReleasePlan({
      repositoryRoot: "/repo",
      packageRoot: "/repo/packages/macos-machine-vitals",
      teamId: DEFAULT_TEAM_ID,
      version: "0.2.0",
      stagedAppPath: `/repo/packages/macos-machine-vitals/dist/release/${APP_BUNDLE_NAME}`,
      tempNotarizationZipPath: "/tmp/asc-notarize/Machine Vitals.zip",
      distributableZipPath:
        "/repo/packages/macos-machine-vitals/dist/release/Machine-Vitals-0.2.0.zip",
    });

    expect(plan.buildCommand).toEqual(["/bin/bash", "scripts/bundle.sh"]);
    expect(plan.readinessCommand).toEqual([
      "asc",
      "certificates",
      "developer-id-check",
      "--strict",
      "--output",
      "json",
    ]);
    expect(plan.signCommand).toContain("--options");
    expect(plan.signCommand).toContain("runtime");
    expect(plan.signCommand).toContain(
      `<Developer ID Application (${DEFAULT_TEAM_ID})>`,
    );
    expect(plan.notarizeCommands.map((cmd) => cmd.slice(0, 3))).toEqual([
      ["asc", "notarization", "package"],
      ["asc", "notarization", "submit"],
      ["asc", "notarization", "staple"],
      ["asc", "notarization", "validate"],
    ]);
    expect(plan.assessCommand).toEqual([
      "spctl",
      "--assess",
      "--type",
      "execute",
      "--verbose=4",
      `/repo/packages/macos-machine-vitals/dist/release/${APP_BUNDLE_NAME}`,
    ]);
    expect(plan.distributableZipCommand).toEqual([
      "ditto",
      "-c",
      "-k",
      "--sequesterRsrc",
      "--keepParent",
      `/repo/packages/macos-machine-vitals/dist/release/${APP_BUNDLE_NAME}`,
      "/repo/packages/macos-machine-vitals/dist/release/Machine-Vitals-0.2.0.zip",
    ]);
  });
});
