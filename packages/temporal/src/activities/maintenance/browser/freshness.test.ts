import { describe, expect, test, vi } from "vitest";
import { checkBrowserFreshness } from "./freshness.ts";

function createStubFetch(options: {
  readonly stableVersion: string;
  readonly ubolTag: string;
  readonly clusterVersion: string;
}): typeof fetch {
  return Object.assign(
    (input: Parameters<typeof fetch>[0]) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (url.includes("last-known-good-versions.json")) {
        return Promise.resolve(
          Response.json({
            channels: { Stable: { version: options.stableVersion } },
          }),
        );
      }
      if (url.includes("uBOL-home/releases/latest")) {
        return Promise.resolve(Response.json({ tag_name: options.ubolTag }));
      }
      if (url.includes("/trpc/doctor")) {
        return Promise.resolve(
          Response.json({
            result: {
              data: { ok: true, chromiumVersion: options.clusterVersion },
            },
          }),
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    },
    { preconnect: vi.fn() },
  );
}

const TEST_ENV = {
  BROWSER_INTERNAL_URL: "http://browser.browser.svc.cluster.local:7490",
  BROWSER_TOKEN_TEMPORAL: "test-token",
};

describe("checkBrowserFreshness", () => {
  test("reports healthy when cluster Chromium is within 1 milestone of stable", async () => {
    const report = await checkBrowserFreshness({
      env: TEST_ENV,
      fetchFn: createStubFetch({
        stableVersion: "159.0.8200.12",
        ubolTag: "uBOLite_2026.1204.2038",
        clusterVersion: "158.0.8127.107",
      }),
    });
    expect(report).toEqual({
      ok: true,
      latestChromeStable: "159.0.8200.12",
      clusterChromiumVersion: "158.0.8127.107",
      chromeMilestoneLag: 1,
      ubolLatestVersion: "2026.1204.2038",
      clusterDoctorOk: true,
      notes: [],
    });
  });

  test("flags drift when cluster Chromium lags by 2+ milestones", async () => {
    const report = await checkBrowserFreshness({
      env: TEST_ENV,
      fetchFn: createStubFetch({
        stableVersion: "160.0.8300.1",
        ubolTag: "uBOLite_2026.1220.1000",
        clusterVersion: "158.0.8127.107",
      }),
    });
    expect(report.ok).toBe(false);
    expect(report.chromeMilestoneLag).toBe(2);
    expect(report.notes[0]).toContain(
      "lags stable 160.0.8300.1 by 2 milestones",
    );
  });
});
