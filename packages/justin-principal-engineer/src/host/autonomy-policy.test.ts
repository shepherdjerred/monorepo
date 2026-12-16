import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { FlagsProvider } from "@shepherdjerred/feature-flags/providers/flags.ts";
import { StaticProvider } from "@shepherdjerred/feature-flags/providers/static.ts";
import {
  autonomyEnabled,
  justinFeatureFlagEnvironment,
} from "#src/host/autonomy-policy.ts";
import { ConfigSchema, TrackerIssueSchema } from "#src/domain/schemas.ts";
import { runtimePaths } from "#src/runtime/paths.ts";

afterEach(shutdownFeatureFlags);

function sampleIssue(identifier = "AI-104") {
  return TrackerIssueSchema.parse({
    id: "fixture",
    identifier,
    title: "CLI help",
    description: null,
    url: `https://tracker.tailnet-1a49.ts.net/issues/${identifier}`,
    priority: 1,
    createdAt: "2026-01-01T00:00:00Z",
    team: { key: "AI" },
    state: { name: "Todo", type: "unstarted" },
    labels: { nodes: [] },
  });
}

describe("autonomous delivery policy", () => {
  test("live environment defaults to tailnet Flags justin/prod and respects overrides", () => {
    expect(justinFeatureFlagEnvironment({})).toEqual({
      FEATURE_FLAGS_MODE: "flags",
      FLAGS_URL: "https://flags.tailnet-1a49.ts.net",
      FLAGS_DEPLOYMENT: "justin/prod",
      FLAGS_TRANSPORT: "trpc",
    });
    expect(
      justinFeatureFlagEnvironment({
        FEATURE_FLAGS_MODE: "disabled",
        FLAGS_URL: "http://127.0.0.1:7361",
        FLAGS_DEPLOYMENT: "justin/beta",
      }),
    ).toEqual({
      FEATURE_FLAGS_MODE: "disabled",
      FLAGS_URL: "http://127.0.0.1:7361",
      FLAGS_DEPLOYMENT: "justin/beta",
      FLAGS_TRANSPORT: "trpc",
    });
  });

  test("resolves justin_autonomous_devex_enabled from FlagsProvider in flags mode", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "justin-policy-flags-"));
    const paths = runtimePaths(home);
    const config = ConfigSchema.parse(
      await Bun.file(
        new URL("../../config.example.json", import.meta.url),
      ).json(),
    );
    const environment = justinFeatureFlagEnvironment({});
    const requestedUrls: string[] = [];
    const provider = new FlagsProvider({
      url: environment["FLAGS_URL"] ?? "",
      deployment: environment["FLAGS_DEPLOYMENT"] ?? "",
      pollIntervalSeconds: 300,
      fetcher: (url) => {
        requestedUrls.push(url);
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          headers: { get: () => null },
          json: () =>
            Promise.resolve({
              deployment: "justin/prod",
              revision: 1,
              flags: [
                {
                  type: "boolean",
                  key: "justin_autonomous_devex_enabled",
                  default: false,
                  rollouts: [
                    {
                      constraints: [{ property: "issue", value: "AI-104" }],
                      result: true,
                    },
                  ],
                },
              ],
            }),
        });
      },
    });
    try {
      await Bun.write(
        paths.config,
        JSON.stringify({
          ...config,
          autonomy: { enabledIssueIdentifiers: ["AI-105"] },
        }),
      );
      await initFeatureFlags({ environment, provider });
      expect(requestedUrls).toEqual([
        "https://flags.tailnet-1a49.ts.net/v1/deployments/justin/prod/snapshot",
      ]);
      await expect(autonomyEnabled(sampleIssue("AI-104"), paths)).resolves.toBe(
        true,
      );
      await expect(autonomyEnabled(sampleIssue("AI-105"), paths)).resolves.toBe(
        false,
      );
    } finally {
      await rm(home, { recursive: true });
    }
  });

  test("file targeting is fresh and a resolved false flag revokes it", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "justin-policy-"));
    const paths = runtimePaths(home);
    const config = ConfigSchema.parse(
      await Bun.file(
        new URL("../../config.example.json", import.meta.url),
      ).json(),
    );
    const issue = sampleIssue("AI-104");
    try {
      await initFeatureFlags({
        environment: { FEATURE_FLAGS_MODE: "disabled" },
      });
      await Bun.write(paths.config, JSON.stringify(config));
      await expect(autonomyEnabled(issue, paths)).resolves.toBe(false);
      await Bun.write(
        paths.config,
        JSON.stringify({
          ...config,
          autonomy: { enabledIssueIdentifiers: ["AI-104"] },
        }),
      );
      await expect(autonomyEnabled(issue, paths)).resolves.toBe(true);
      await expect(
        autonomyEnabled({ ...issue, identifier: "AI-105" }, paths),
      ).resolves.toBe(false);
      await shutdownFeatureFlags();
      await initFeatureFlags({
        environment: { FEATURE_FLAGS_MODE: "disabled" },
        provider: new StaticProvider({
          justin_autonomous_devex_enabled: false,
        }),
      });
      await expect(autonomyEnabled(issue, paths)).resolves.toBe(false);
    } finally {
      await rm(home, { recursive: true });
    }
  });
});
