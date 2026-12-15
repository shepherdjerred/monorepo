import { describe, expect, test } from "vitest";
import rawCatalog from "@shepherdjerred/version-catalog/catalog.json" with { type: "json" };
import { createRevisionCatalogReader } from "./revision-catalog.ts";

const REVISION = "b".repeat(40);
const PIPELINE_URL = "https://woodpecker.sjer.red/api/repos/1/pipelines/21709";
const CATALOG_URL = `https://raw.githubusercontent.com/shepherdjerred/monorepo/${REVISION}/packages/version-catalog/src/catalog.json`;
const acquiring = {
  sourceRevision: REVISION,
  pipeline: { repositoryId: 1, pipelineNumber: 21_709 },
};
const mainPush = {
  number: 21_709,
  commit: REVISION,
  message: "feat(homelab): install trust-manager",
  author: "jerred",
  branch: "main",
  event: "push",
  status: "running",
  finished: 0,
};
/** Reproduce the #5603 shape even after trust-manager joins the bundled catalog. */
const fixtureChart = {
  name: "revision-catalog-fixture-chart",
  category: "upstream",
  artifactType: "helm-chart",
  management: {
    managed: true,
    datasource: "helm",
    registryUrl: "https://charts.jetstack.io",
    versioning: "semver",
  },
  value: "v0.26.0",
  component: true,
};
const catalogAtRevision = {
  ...rawCatalog,
  entries: [...rawCatalog.entries, fixtureChart],
};

/** Woodpecker and GitHub as one transport, recording every read. */
function upstream(
  answers: { pipeline?: Response; catalog?: () => Response } = {},
) {
  const reads: { url: string; authorization: string | null }[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    reads.push({
      url,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    if (url === PIPELINE_URL)
      return Promise.resolve(
        answers.pipeline?.clone() ?? Response.json(mainPush),
      );
    if (url === CATALOG_URL)
      return Promise.resolve(
        answers.catalog?.() ?? Response.json(catalogAtRevision),
      );
    return Promise.reject(new Error(`Unexpected read ${url}`));
  };
  return { reads, fetch };
}

function reader(fetch: ReturnType<typeof upstream>["fetch"]) {
  return createRevisionCatalogReader({
    ciOrigin: "https://woodpecker.sjer.red",
    repositoryId: 1,
    ciToken: "test-only-credential",
    fetch,
  });
}

describe("the version catalog at an acquisition's own main revision", () => {
  test("is read at the exact main push the acquisition names, including a component the bundle lacks", async () => {
    const { reads, fetch } = upstream();
    const entries = await reader(fetch)(acquiring);
    expect(entries.map((entry) => entry.name)).toContain(fixtureChart.name);
    expect(entries.every((entry) => entry.component === true)).toBe(true);
    expect(reads).toEqual([
      { url: PIPELINE_URL, authorization: "Bearer test-only-credential" },
      { url: CATALOG_URL, authorization: null },
    ]);
  });

  test("reads a commit's catalog once but proves the pipeline on every acquisition", async () => {
    const { reads, fetch } = upstream();
    const read = reader(fetch);
    await read(acquiring);
    await read(acquiring);
    expect(reads.map((entry) => entry.url)).toEqual([
      PIPELINE_URL,
      CATALOG_URL,
      PIPELINE_URL,
    ]);
  });

  test.each([
    ["a pull request pipeline", { event: "pull_request" }],
    ["another branch", { branch: "feature" }],
    ["a different commit", { commit: "c".repeat(40) }],
    ["a different pipeline", { number: 21_708 }],
  ])("refuses %s before reading any catalog", async (_label, change) => {
    const { reads, fetch } = upstream({
      pipeline: Response.json({ ...mainPush, ...change }),
    });
    await expect(reader(fetch)(acquiring)).rejects.toMatchObject({
      code: "INVALID",
      message: "Pipeline does not verify this exact main push revision",
    });
    expect(reads.map((entry) => entry.url)).toEqual([PIPELINE_URL]);
  });

  test("refuses another repository's pipeline and a revision that is not a commit, without reading", async () => {
    const { reads, fetch } = upstream();
    await expect(
      reader(fetch)({
        ...acquiring,
        pipeline: { repositoryId: 2, pipelineNumber: 21_709 },
      }),
    ).rejects.toMatchObject({ code: "INVALID" });
    await expect(
      reader(fetch)({ ...acquiring, sourceRevision: "main" }),
    ).rejects.toMatchObject({ code: "INVALID" });
    expect(reads).toEqual([]);
  });

  test("refuses a catalog this server's contract cannot parse, or a revision without one", async () => {
    const unknownField = upstream({
      catalog: () =>
        Response.json({
          ...catalogAtRevision,
          entries: [{ ...fixtureChart, component: "staged" }],
        }),
    });
    await expect(reader(unknownField.fetch)(acquiring)).rejects.toMatchObject({
      code: "INVALID",
      message: `The version catalog at ${REVISION} does not satisfy this server's catalog contract`,
    });
    const missing = upstream({
      catalog: () => new Response("404: Not Found", { status: 404 }),
    });
    await expect(reader(missing.fetch)(acquiring)).rejects.toMatchObject({
      code: "INVALID",
    });
    const garbled = upstream({ catalog: () => new Response("{") });
    await expect(reader(garbled.fetch)(acquiring)).rejects.toMatchObject({
      code: "INVALID",
    });
  });

  test("pauses when Woodpecker, GitHub or the CI credential is unavailable, and retries a failed read", async () => {
    const ci = upstream({ pipeline: new Response(null, { status: 503 }) });
    await expect(reader(ci.fetch)(acquiring)).rejects.toMatchObject({
      code: "PAUSED",
    });
    let outage = true;
    const github = upstream({
      catalog: () =>
        outage
          ? new Response(null, { status: 502 })
          : Response.json(catalogAtRevision),
    });
    const read = reader(github.fetch);
    await expect(read(acquiring)).rejects.toMatchObject({ code: "PAUSED" });
    outage = false;
    const recovered = await read(acquiring);
    expect(recovered.length).toBeGreaterThan(0);
    const cut = upstream({
      catalog: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("connection reset"));
            },
          }),
        ),
    });
    await expect(reader(cut.fetch)(acquiring)).rejects.toMatchObject({
      code: "PAUSED",
    });
    const unconfigured = createRevisionCatalogReader({
      ciOrigin: "https://woodpecker.sjer.red",
      repositoryId: 1,
      ciToken: undefined,
      fetch: upstream().fetch,
    });
    await expect(unconfigured(acquiring)).rejects.toMatchObject({
      code: "PAUSED",
    });
  });
});
