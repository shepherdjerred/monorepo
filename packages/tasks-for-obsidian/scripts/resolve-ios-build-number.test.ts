import { describe, expect, it } from "vitest";
import { resolveIosBuildNumber } from "./resolve-ios-build-number.ts";

describe("resolveIosBuildNumber", () => {
  it("prefers CI_BUILD_NUMBER from Xcode Cloud when set", () => {
    const resolved = resolveIosBuildNumber({
      env: {
        CI_BUILD_NUMBER: "412",
        FACET_IOS_BUILD_NUMBER: "99",
        CI_PIPELINE_NUMBER: "77",
      },
      gitCommitCount: () => 1234,
    });
    expect(resolved).toEqual({
      buildNumber: 412,
      source: "ci-build-number",
    });
  });

  it("falls back to FACET_IOS_BUILD_NUMBER, then CI_PIPELINE_NUMBER, then git commit count", () => {
    expect(
      resolveIosBuildNumber({
        env: { FACET_IOS_BUILD_NUMBER: "88", CI_PIPELINE_NUMBER: "55" },
        gitCommitCount: () => 500,
      }),
    ).toEqual({ buildNumber: 88, source: "facet-ios-build-number" });

    expect(
      resolveIosBuildNumber({
        env: { CI_PIPELINE_NUMBER: "55" },
        gitCommitCount: () => 500,
      }),
    ).toEqual({ buildNumber: 55, source: "ci-pipeline-number" });

    expect(
      resolveIosBuildNumber({
        env: {},
        gitCommitCount: () => 500,
      }),
    ).toEqual({ buildNumber: 500, source: "git-commit-count" });
  });

  it("ignores non-numeric or zero environment values and rejects invalid commit counts", () => {
    expect(
      resolveIosBuildNumber({
        env: {
          CI_BUILD_NUMBER: "0",
          FACET_IOS_BUILD_NUMBER: "abc",
          CI_PIPELINE_NUMBER: "-3",
        },
        gitCommitCount: () => 42,
      }),
    ).toEqual({ buildNumber: 42, source: "git-commit-count" });

    expect(() =>
      resolveIosBuildNumber({
        env: {},
        gitCommitCount: () => 0,
      }),
    ).toThrow(/positive git commit count/u);
  });
});
