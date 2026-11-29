import { expect, test } from "vitest";
import { createImageRefreshVerifier } from "./image-refresh-verifier.ts";

const sha = "a".repeat(40);
const input = {
  requestId: "refresh",
  sourceRevision: sha,
  sourceCiUrl: "https://ci.example/repos/1/pipeline/100",
};
function verifier(
  changes: {
    main?: string;
    event?: string;
    commit?: string;
    branch?: string;
    status?: string;
    finished?: number;
    workflows?: { name: string; state: string }[];
    githubToken?: null;
    allowVerifiedAncestor?: boolean;
    comparison?: unknown;
    compareStatus?: number;
  } = {},
) {
  return createImageRefreshVerifier({
    origin: "https://ci.example",
    repositoryId: 1,
    ciToken: "test",
    githubToken: changes.githubToken === null ? undefined : "test",
    allowVerifiedAncestor: changes.allowVerifiedAncestor ?? false,
    fetch: (url) =>
      Promise.resolve(
        (typeof url === "string"
          ? url
          : url instanceof URL
            ? url.href
            : url.url
        ).includes("/compare/")
          ? Response.json(changes.comparison ?? {}, {
              status: changes.compareStatus ?? 200,
            })
          : (typeof url === "string"
                ? url
                : url instanceof URL
                  ? url.href
                  : url.url
              ).startsWith("https://api.github.com/")
            ? Response.json({ sha: changes.main ?? sha })
            : Response.json({
                number: 100,
                commit: changes.commit ?? sha,
                message: "test",
                author: "test",
                branch: changes.branch ?? "main",
                ref: "refs/heads/main",
                event: changes.event ?? "push",
                status: changes.status ?? "success",
                finished: changes.finished ?? 123,
                workflows:
                  changes.workflows ??
                  ["verify", "images", "helm-push", "delivery-publish"].map(
                    (name) => ({ name, state: "success" }),
                  ),
              }),
      ),
  });
}

test("accepts a successful exact main push", async () => {
  await expect(verifier().source(input)).resolves.toBeUndefined();
});

const newer = "b".repeat(40);
const completeComparison = {
  status: "ahead",
  base_commit: { sha },
  merge_base_commit: { sha },
  ahead_by: 1,
  behind_by: 0,
  total_commits: 1,
  commits: [{ sha: newer }],
};

test("accepts an ancestor only with complete authenticated ancestry evidence and explicit CAS opt-in", async () => {
  await expect(
    verifier({
      main: newer,
      allowVerifiedAncestor: true,
      comparison: completeComparison,
    }).source(input),
  ).resolves.toBeUndefined();
  await expect(
    verifier({ main: newer, comparison: completeComparison }).source(input),
  ).rejects.toMatchObject({ code: "SOURCE_SUPERSEDED" });
});

test("pins both compared SHAs and authenticates the GitHub proof request", async () => {
  const seen: { url: string; authorization: string | null }[] = [];
  const instance = createImageRefreshVerifier({
    origin: "https://ci.example",
    repositoryId: 1,
    ciToken: "ci-test-token",
    githubToken: "github-test-token",
    allowVerifiedAncestor: true,
    fetch: (request, init) => {
      const url =
        typeof request === "string"
          ? request
          : request instanceof URL
            ? request.href
            : request.url;
      seen.push({
        url,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      if (url.includes("/compare/"))
        return Promise.resolve(Response.json(completeComparison));
      if (url.startsWith("https://api.github.com/"))
        return Promise.resolve(Response.json({ sha: newer }));
      return Promise.resolve(
        Response.json({
          number: 100,
          commit: sha,
          message: "test",
          author: "test",
          branch: "main",
          ref: "refs/heads/main",
          event: "push",
          status: "success",
          finished: 123,
          workflows: ["verify", "images", "helm-push", "delivery-publish"].map(
            (name) => ({ name, state: "success" }),
          ),
        }),
      );
    },
  });
  await instance.source(input);
  expect(seen).toContainEqual({
    url: `https://api.github.com/repos/shepherdjerred/monorepo/compare/${sha}...${newer}`,
    authorization: "Bearer github-test-token",
  });
});

test.each([
  { ...completeComparison, status: "diverged" },
  { ...completeComparison, merge_base_commit: { sha: "c".repeat(40) } },
  { ...completeComparison, behind_by: 1 },
])("rejects an abandoned or force-pushed source: %s", async (comparison) => {
  await expect(
    verifier({ main: newer, allowVerifiedAncestor: true, comparison }).source(
      input,
    ),
  ).rejects.toMatchObject({ code: "SOURCE_SUPERSEDED" });
});

test.each([
  {},
  { ...completeComparison, base_commit: { sha: "c".repeat(40) } },
  { ...completeComparison, total_commits: 251, ahead_by: 251 },
  { ...completeComparison, total_commits: 2, ahead_by: 2 },
  { ...completeComparison, commits: [{ sha: "c".repeat(40) }] },
])(
  "fails closed on missing, inconsistent or truncated ancestry evidence: %s",
  async (comparison) => {
    await expect(
      verifier({ main: newer, allowVerifiedAncestor: true, comparison }).source(
        input,
      ),
    ).rejects.toMatchObject({ code: "PAUSED" });
  },
);

test("fails closed when GitHub compare is unavailable", async () => {
  await expect(
    verifier({
      main: newer,
      allowVerifiedAncestor: true,
      comparison: {},
      compareStatus: 503,
    }).source(input),
  ).rejects.toMatchObject({ code: "PAUSED" });
});
test("rejects a verified push when main has advanced", async () => {
  await expect(
    verifier({ main: "b".repeat(40) }).source(input),
  ).rejects.toMatchObject({
    code: "SOURCE_SUPERSEDED",
    message: expect.stringContaining("advanced"),
  });
});
test("fails closed when authenticated GitHub HEAD is unavailable", async () => {
  await expect(
    verifier({ githubToken: null }).source(input),
  ).rejects.toMatchObject({
    code: "PAUSED",
    message: expect.stringContaining("credentials"),
  });
});
test.each([
  { event: "manual" },
  { commit: "b".repeat(40) },
  { branch: "other" },
  { status: "failure" },
  { finished: 0 },
  { workflows: [{ name: "verify", state: "success" }] },
])("rejects an unqualified source: %s", async (changes) => {
  await expect(verifier(changes).source(input)).rejects.toMatchObject({
    code: "INVALID",
  });
});
