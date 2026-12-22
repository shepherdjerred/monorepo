import { describe, expect, test } from "vitest";
import { resolveMergeTrainPaths } from "#src/merge-train-paths.ts";

const BASE_SHA = "1".repeat(40);
const HEAD_SHA = "2".repeat(40);

function truncatedCompareResponse(): Response {
  return Response.json({
    status: "ahead",
    merge_base_commit: { sha: BASE_SHA },
    files: Array.from({ length: 300 }, (_, i) => ({
      filename: `packages/media/src/file-${String(i)}.ts`,
    })),
  });
}

function neverResolvingFetch(): Promise<Response> {
  return new Promise<Response>(() => {
    // intentionally never resolves
  });
}

describe("resolveMergeTrainPaths", () => {
  test("fetches pages 2..last in parallel when GitHub Link rel=last is present", async () => {
    const totalFiles = 2650;
    const lastPage = Math.ceil(totalFiles / 100);
    let inFlight = 0;
    let maxInFlight = 0;

    const authenticated = async (
      input: string | Request | URL,
    ): Promise<Response> => {
      const parsed = new URL(
        input instanceof Request ? input.url : String(input),
      );
      if (parsed.pathname.includes("/compare/")) {
        return truncatedCompareResponse();
      }
      const page = Number(parsed.searchParams.get("page") ?? "1");
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;

      const start = (page - 1) * 100;
      const count = Math.min(100, totalFiles - start);
      const body = Array.from({ length: count }, (_, i) => ({
        filename: `packages/media/src/f-${String(start + i)}.ts`,
      }));
      const headers: Record<string, string> =
        page === 1
          ? {
              Link: `<https://api.github.com/repositories/1/pulls/6749/files?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/1/pulls/6749/files?per_page=100&page=${String(lastPage)}>; rel="last"`,
            }
          : {};
      return Response.json(body, { headers });
    };

    const paths = await resolveMergeTrainPaths({
      repository: "shepherdjerred/monorepo",
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      members: [{ pr: 6749 }],
      authenticated,
    });

    expect(paths).toHaveLength(totalFiles);
    expect(maxInFlight).toBeGreaterThanOrEqual(5);
  });

  test("fails closed after page 1 when Link rel=last exceeds the 30-page GitHub cap", async () => {
    let pullRequests = 0;
    const authenticated = async (
      input: string | Request | URL,
    ): Promise<Response> => {
      const parsed = new URL(
        input instanceof Request ? input.url : String(input),
      );
      if (parsed.pathname.includes("/compare/")) {
        return truncatedCompareResponse();
      }
      pullRequests += 1;
      const body = Array.from({ length: 100 }, (_, i) => ({
        filename: `packages/media/src/f-${String(i)}.ts`,
      }));
      return Response.json(body, {
        headers: {
          Link: `<https://api.github.com/repositories/1/pulls/9999/files?per_page=100&page=31>; rel="last"`,
        },
      });
    };

    const paths = await resolveMergeTrainPaths({
      repository: "shepherdjerred/monorepo",
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      members: [{ pr: 9999 }],
      authenticated,
    });

    expect(paths).toBeUndefined();
    expect(pullRequests).toBe(1);
  });

  test("returns undefined when path resolution exceeds its wall-clock budget", async () => {
    const startedAt = Date.now();
    const paths = await resolveMergeTrainPaths({
      repository: "shepherdjerred/monorepo",
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
      members: [{ pr: 6749 }],
      authenticated: neverResolvingFetch,
      budgetMs: 40,
    });

    expect(paths).toBeUndefined();
    expect(Date.now() - startedAt).toBeLessThan(500);
  });
});
