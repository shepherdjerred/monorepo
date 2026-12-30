import { describe, expect, test } from "vitest";
import { parseRenovateLookupInventory } from "#activities/renovate/ranking-report.ts";
import {
  dateDockerUpdates,
  dockerHubRepository,
} from "./ranking-docker-dates.ts";

const now = new Date("2026-12-23T12:00:00Z");
const policy = {
  minimumReleaseAge: "30 days",
  minimumReleaseAgeBehaviour: "timestamp-required",
  internalChecksFilter: "strict",
};
const proposed = `sha256:${"a".repeat(64)}`;
const rebuilt = `sha256:${"b".repeat(64)}`;

function dockerReport(
  updates: readonly Record<string, unknown>[],
  dependency: Record<string, unknown> = {},
) {
  return {
    repositories: {
      local: {
        packageFiles: {
          dockerfile: [
            {
              packageFile: "app/Dockerfile",
              deps: updates.map((update) => ({
                depName: "docker/dockerfile",
                packageName: "docker/dockerfile",
                datasource: "docker",
                currentValue: "1",
                currentVersion: "1",
                currentDigest: `sha256:${"c".repeat(64)}`,
                ...dependency,
                updates: [
                  {
                    branchName: "renovate/image",
                    updateType: "digest",
                    newValue: "1",
                    newDigest: proposed,
                    pendingChecks: true,
                    ...update,
                  },
                ],
              })),
            },
          ],
        },
      },
    },
  };
}

function hub(
  digest: string,
  pushed = "2026-11-20T09:23:37.908703Z",
  requests: { url: string; headers: Headers }[] = [],
) {
  return (url: string, init?: RequestInit) => {
    requests.push({ url, headers: new Headers(init?.headers) });
    return Promise.resolve(
      Response.json({ digest, tag_last_pushed: pushed, images: [] }),
    );
  };
}

async function bakes(
  report: unknown,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  config: Record<string, unknown> = policy,
) {
  const dated = await dateDockerUpdates(report, config, { fetchImpl });
  return {
    warnings: dated.warnings,
    bakes: parseRenovateLookupInventory(dated.report, config, now).targets.map(
      ({ bake }) => bake,
    ),
  };
}

function limited() {
  return new Response(null, { status: 429, headers: { "retry-after": "0" } });
}

describe("Docker digest publication dates", () => {
  test("dates the exact proposed digest anonymously and applies the 30-day rule", async () => {
    const requests: { url: string; headers: Headers }[] = [];
    const old = await bakes(
      dockerReport([{}, {}]),
      hub(proposed, undefined, requests),
    );
    expect(old.bakes).toHaveLength(2);
    expect(old.bakes[0]).toMatchObject({
      state: "ready",
      latestReleaseAt: "2026-11-20T09:23:37.908Z",
    });
    // One request serves every declaration of a tag.
    expect(requests.map(({ url }) => url)).toEqual([
      "https://hub.docker.com/v2/repositories/docker/dockerfile/tags/1",
    ]);
    expect(requests[0]?.headers.has("authorization")).toBe(false);

    const recent = await bakes(
      dockerReport([{}]),
      hub(proposed, "2026-12-01T00:00:00Z"),
    );
    expect(recent.bakes[0]?.state).toBe("waiting");
  });

  test("keeps the target unknown when the tag has moved to another digest", async () => {
    const result = await bakes(dockerReport([{}]), hub(rebuilt));
    expect(result.bakes[0]).toMatchObject({
      state: "unknown",
      eligibleAt: null,
    });
    expect(result.warnings).toEqual([]);
  });

  test.each([
    ["ghcr.io", "maintainerr/maintainerr"],
    ["ghcr.io", "jkroepke/kube-webhook-certgen"],
    ["ghcr.io", "oliver006/redis_exporter"],
    ["quay.io", "kiwigrid/k8s-sidecar"],
  ])(
    "dates %s/%s only when its Docker Hub mirror agrees",
    async (host, name) => {
      const report = dockerReport(
        [{ updateType: "minor", newValue: "1.2.0" }],
        {
          depName: name,
          packageName: name,
          registryUrls: [`https://${host}/`],
        },
      );
      const requests: { url: string; headers: Headers }[] = [];
      const matched = await bakes(report, hub(proposed, undefined, requests));
      expect(requests.map(({ url }) => new URL(url).pathname)).toEqual([
        `/v2/repositories/${name}/tags/1.2.0`,
      ]);
      expect(matched.bakes[0]?.state).toBe("ready");
      const mismatched = await bakes(report, hub(rebuilt));
      expect(mismatched.bakes[0]?.state).toBe("unknown");
    },
  );

  test.each([
    ["a failed request", () => Promise.reject(new Error("offline"))],
    [
      "an undated tag",
      () =>
        Promise.resolve(
          Response.json({ digest: proposed, tag_last_pushed: null }),
        ),
    ],
  ])("keeps the target unknown and warns after %s", async (_, fetchImpl) => {
    const result = await bakes(dockerReport([{}]), fetchImpl);
    expect(result.bakes[0]?.state).toBe("unknown");
    expect(result.warnings).toEqual([
      "Docker Hub publication dates could not be read for docker/dockerfile:1.",
    ]);
  });

  test("retries one rate-limited request, then stops asking", async () => {
    let calls = 0;
    const recovered = await bakes(dockerReport([{}]), async (url, init) => {
      calls += 1;
      return calls === 1 ? limited() : await hub(proposed)(url, init);
    });
    expect(recovered.bakes[0]?.state).toBe("ready");
    expect(calls).toBe(2);

    let refused = 0;
    const tags = Array.from({ length: 20 }, (_, index) => ({
      newValue: `1.${String(index)}`,
    }));
    const exhausted = await bakes(dockerReport(tags), () => {
      refused += 1;
      return Promise.resolve(limited());
    });
    expect(exhausted.bakes.every(({ state }) => state === "unknown")).toBe(
      true,
    );
    // Two lanes, each with at most one retry.
    expect(refused).toBeLessThanOrEqual(4);
  });

  test("never replaces a date or a pending check that Renovate reported", async () => {
    const requests: { url: string; headers: Headers }[] = [];
    const reported = await bakes(
      dockerReport([{ releaseTimestamp: "2026-10-01T00:00:00Z" }]),
      hub(proposed, undefined, requests),
    );
    expect(requests).toEqual([]);
    expect(reported.bakes[0]).toMatchObject({
      state: "unknown",
      reason: "Renovate still reports pending checks.",
    });

    const confidence = await bakes(dockerReport([{}]), hub(proposed), {
      ...policy,
      packageRules: [{ minimumConfidence: "high" }],
    });
    expect(confidence.bakes[0]?.state).toBe("unknown");
  });

  test.each([
    ["php", undefined, "library/php"],
    ["library/nginx", "https://docker.io/", "library/nginx"],
    ["docker.io/library/swift", "https://index.docker.io", "library/swift"],
    ["linuxserver/sonarr", "https://ghcr.io/", "linuxserver/sonarr"],
    ["recyclarr", "https://ghcr.io/recyclarr", "recyclarr/recyclarr"],
    ["public.ecr.aws/aws-cli/aws-cli", undefined, "amazon/aws-cli"],
    ["siderolabs/kubelet", "https://ghcr.io/", undefined],
    ["mcr.microsoft.com/playwright", undefined, undefined],
    ["kueue/charts/kueue", "https://registry.k8s.io/", undefined],
  ])("resolves %s from %s to %s", (packageName, registry, expected) => {
    expect(
      dockerHubRepository({
        packageName,
        datasource: "docker",
        ...(registry === undefined ? {} : { registryUrls: [registry] }),
      }),
    ).toBe(expected);
  });
});
