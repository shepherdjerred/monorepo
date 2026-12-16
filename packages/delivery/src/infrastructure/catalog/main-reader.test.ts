import { describe, expect, test } from "vitest";
import { createMainCatalogReader } from "./main-reader.ts";
import { catalogDocument } from "#testing/catalog-fixture.ts";

const COMMIT = "a".repeat(40);
const CI_ORIGIN = "https://woodpecker.sjer.red";

function urlOf(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

function woodpeckerPipelineResponse(overrides: Record<string, unknown> = {}) {
  return Response.json({
    number: 500,
    event: "push",
    branch: "main",
    commit: COMMIT,
    message: "feat: reconcile catalog",
    author: "shepherdjerred",
    status: "running",
    finished: 0,
    ...overrides,
  });
}

describe("createMainCatalogReader", () => {
  test("verifies the exact main push pipeline and assembles the catalog document at commitSha", async () => {
    const doc = await catalogDocument();
    const { recipes, configurations, ...core } = doc;
    const files = new Map<string, unknown>([
      ["packages/ops-model/catalog-document.json", core],
    ]);
    for (const env of core.environments) {
      const recipe = recipes.find((entry) => entry.id === env.recipeRevisionId);
      const config = configurations.find(
        (entry) => entry.id === env.configurationRevisionId,
      );
      files.set(
        `packages/delivery/registrations/v2/${env.id}/recipe.json`,
        recipe,
      );
      files.set(
        `packages/delivery/registrations/v2/${env.id}/configuration.json`,
        config,
      );
    }
    const requested: string[] = [];
    const reader = createMainCatalogReader({
      ciOrigin: CI_ORIGIN,
      repositoryId: 1,
      ciToken: "wp-token",
      fetch: async (input) => {
        const url = urlOf(input);
        requested.push(url);
        if (url === `${CI_ORIGIN}/api/repos/1/pipelines/500`)
          return woodpeckerPipelineResponse();
        return new Response("not found", { status: 404 });
      },
      githubFetch: async (input) => {
        const url = urlOf(input);
        const prefix = `https://raw.githubusercontent.com/shepherdjerred/monorepo/${COMMIT}/`;
        if (!url.startsWith(prefix))
          return new Response("bad url", { status: 400 });
        const payload = files.get(url.slice(prefix.length));
        if (payload === undefined)
          return new Response("not found", { status: 404 });
        return Response.json(payload);
      },
    });

    const loaded = await reader({ pipelineNumber: 500, commitSha: COMMIT });
    expect(loaded.services.map((service) => service.id).toSorted()).toEqual(
      doc.services.map((service) => service.id).toSorted(),
    );
    expect(loaded.environments.map((env) => env.id).toSorted()).toEqual(
      doc.environments.map((env) => env.id).toSorted(),
    );
    expect(requested).toContain(`${CI_ORIGIN}/api/repos/1/pipelines/500`);
  });

  test("rejects missing recipe files and non-main pipelines", async () => {
    const doc = await catalogDocument();
    const { recipes: _r, configurations: _c, ...core } = doc;
    const reader = createMainCatalogReader({
      ciOrigin: CI_ORIGIN,
      repositoryId: 1,
      ciToken: "wp-token",
      fetch: async () => woodpeckerPipelineResponse(),
      githubFetch: async (input) => {
        const url = urlOf(input);
        if (url.endsWith("catalog-document.json")) return Response.json(core);
        return new Response("not found", { status: 404 });
      },
    });
    await expect(
      reader({ pipelineNumber: 500, commitSha: COMMIT }),
    ).rejects.toThrow(/missing packages\/delivery\/registrations\/v2/u);

    const prReader = createMainCatalogReader({
      ciOrigin: CI_ORIGIN,
      repositoryId: 1,
      ciToken: "wp-token",
      fetch: async () => woodpeckerPipelineResponse({ event: "pull_request" }),
    });
    await expect(
      prReader({ pipelineNumber: 500, commitSha: COMMIT }),
    ).rejects.toThrow(/main/u);
  });

  test("surfaces GitHub outage as PAUSED and unconfigured CI token as PAUSED", async () => {
    const unconfigured = createMainCatalogReader({
      ciOrigin: CI_ORIGIN,
      repositoryId: 1,
      ciToken: undefined,
    });
    await expect(
      unconfigured({ pipelineNumber: 500, commitSha: COMMIT }),
    ).rejects.toMatchObject({ code: "PAUSED" });

    const outage = createMainCatalogReader({
      ciOrigin: CI_ORIGIN,
      repositoryId: 1,
      ciToken: "wp-token",
      fetch: async () => woodpeckerPipelineResponse(),
      githubFetch: async () => new Response("upstream error", { status: 503 }),
    });
    await expect(
      outage({ pipelineNumber: 500, commitSha: COMMIT }),
    ).rejects.toMatchObject({ code: "PAUSED" });
  });
});
