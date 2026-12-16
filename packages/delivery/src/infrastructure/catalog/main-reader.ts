import { z } from "zod";
import {
  CatalogConfigurationSchema,
  CatalogRecipeSchema,
} from "@shepherdjerred/ops-model/catalog-document-shape.ts";
import { CatalogCoreSchema } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { parseCatalogDocument } from "@shepherdjerred/ops-model/catalog-document.ts";
import { DeliveryError } from "#domain/error.ts";
import { boundedBody } from "#infrastructure/artifact-stores/oci-registry.ts";
import { exactMainPushPipeline } from "#infrastructure/qualification.ts";
import {
  type CatalogDocument,
  CatalogDocumentSchema,
} from "#shared/model/catalog-contract.ts";

type CiTransport = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

type Transport = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Exact main-branch pipeline coordinates verified before reading catalog files. */
export type MainCatalogCoordinates = {
  pipelineNumber: number;
  commitSha: string;
};

/** Loads and validates the complete catalog document from an exact verified main commit. */
export type MainCatalogReader = (
  input: MainCatalogCoordinates,
) => Promise<CatalogDocument>;

const CORE_PATH = "packages/ops-model/catalog-document.json";
const REVISIONS_PREFIX = "packages/delivery/registrations/v2";
const MAX_CORE_BYTES = 4 * 1024 * 1024;
const MAX_REVISION_BYTES = 1024 * 1024;
const FETCH_CONCURRENCY = 12;

function refuse(reason: string): never {
  throw new DeliveryError("INVALID", reason);
}

async function readRepoJson(options: {
  commitSha: string;
  repoPath: string;
  limit: number;
  label: string;
  transport: Transport;
}): Promise<unknown> {
  const { commitSha, repoPath, limit, label, transport } = options;
  let response: Response;
  try {
    response = await transport(
      `https://raw.githubusercontent.com/shepherdjerred/monorepo/${commitSha}/${repoPath}`,
      { redirect: "error", signal: AbortSignal.timeout(15_000) },
    );
  } catch (error) {
    throw new DeliveryError(
      "PAUSED",
      `${label} at ${commitSha} unavailable (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  if (response.status === 404) {
    await response.body?.cancel();
    refuse(`Main revision ${commitSha} is missing ${repoPath}`);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new DeliveryError(
      "PAUSED",
      `${label} at ${commitSha} unavailable (${String(response.status)})`,
    );
  }
  let body: Uint8Array;
  try {
    body = await boundedBody(response, limit, label);
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError(
      "PAUSED",
      `${label} at ${commitSha} unavailable (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  try {
    return JSON.parse(new TextDecoder().decode(body)) as unknown;
  } catch {
    refuse(`${repoPath} at ${commitSha} is not valid JSON`);
  }
}

async function mapBounded<T, U>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<U>,
): Promise<U[]> {
  const results: U[] = Array.from({ length: items.length });
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) continue;
      results[index] = await worker(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, run),
  );
  return results;
}

function dedupeRevisions<T extends { id: string }>(
  items: readonly T[],
  label: string,
  commitSha: string,
): T[] {
  const byId = new Map<string, { item: T; raw: string }>();
  for (const item of items) {
    const raw = JSON.stringify(item);
    const seen = byId.get(item.id);
    if (seen === undefined) {
      byId.set(item.id, { item, raw });
    } else if (seen.raw !== raw) {
      refuse(
        `Conflicting ${label} revision ${item.id} across environments at ${commitSha}`,
      );
    }
  }
  return [...byId.values()].map((entry) => entry.item);
}

/**
 * Verifies a Woodpecker main push pipeline for `commitSha`, fetches the exact
 * committed `catalog-document.json` and every environment's `registrations/v2`
 * `recipe.json` and `configuration.json` from GitHub at `commitSha`, and
 * validates the full Delivery catalog contract (AI-428).
 */
export function createMainCatalogReader(options: {
  ciOrigin: string;
  repositoryId: number;
  ciToken: string | undefined;
  fetch?: CiTransport;
  githubFetch?: Transport;
}): MainCatalogReader {
  const ciTransport: CiTransport = options.fetch ?? fetch;
  const githubTransport: Transport =
    options.githubFetch ?? ((input, init) => ciTransport(input, init));
  return async ({ pipelineNumber, commitSha }) => {
    if (options.ciToken === undefined)
      throw new DeliveryError(
        "PAUSED",
        "CI qualification credentials are not configured",
      );
    if (!/^[a-f0-9]{40}$/u.test(commitSha))
      refuse("Catalog reconcile commitSha must be an exact 40-char hex SHA");
    await exactMainPushPipeline(
      { origin: options.ciOrigin, token: options.ciToken, fetch: ciTransport },
      { repositoryId: options.repositoryId, pipelineNumber },
      commitSha,
    );

    const rawCore = await readRepoJson({
      commitSha,
      repoPath: CORE_PATH,
      limit: MAX_CORE_BYTES,
      label: "Catalog document",
      transport: githubTransport,
    });
    const parsedCore = CatalogCoreSchema.safeParse(rawCore);
    if (!parsedCore.success)
      refuse(
        `Catalog document at ${commitSha} does not satisfy this server's contract: ${parsedCore.error.issues
          .slice(0, 5)
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    const core = parsedCore.data;

    const loaded = await mapBounded(
      core.environments,
      FETCH_CONCURRENCY,
      async (environment) => {
        const [rawRecipe, rawConfig] = await Promise.all([
          readRepoJson({
            commitSha,
            repoPath: `${REVISIONS_PREFIX}/${environment.id}/recipe.json`,
            limit: MAX_REVISION_BYTES,
            label: `Recipe for ${environment.id}`,
            transport: githubTransport,
          }),
          readRepoJson({
            commitSha,
            repoPath: `${REVISIONS_PREFIX}/${environment.id}/configuration.json`,
            limit: MAX_REVISION_BYTES,
            label: `Configuration for ${environment.id}`,
            transport: githubTransport,
          }),
        ]);
        const recipe = CatalogRecipeSchema.safeParse(rawRecipe);
        if (!recipe.success)
          refuse(
            `Recipe for ${environment.id} at ${commitSha} is invalid: ${recipe.error.issues
              .slice(0, 3)
              .map((issue) => issue.message)
              .join("; ")}`,
          );
        if (recipe.data.id !== environment.recipeRevisionId)
          refuse(
            `Recipe file for ${environment.id} holds ${recipe.data.id}, expected ${environment.recipeRevisionId}`,
          );
        const configuration = CatalogConfigurationSchema.safeParse(rawConfig);
        if (!configuration.success)
          refuse(
            `Configuration for ${environment.id} at ${commitSha} is invalid: ${configuration.error.issues
              .slice(0, 3)
              .map((issue) => issue.message)
              .join("; ")}`,
          );
        if (configuration.data.id !== environment.configurationRevisionId)
          refuse(
            `Configuration file for ${environment.id} holds ${configuration.data.id}, expected ${environment.configurationRevisionId}`,
          );
        return { recipe: recipe.data, configuration: configuration.data };
      },
    );

    const assembled = {
      ...core,
      recipes: dedupeRevisions(
        loaded.map((entry) => entry.recipe),
        "recipe",
        commitSha,
      ),
      configurations: dedupeRevisions(
        loaded.map((entry) => entry.configuration),
        "configuration",
        commitSha,
      ),
    };
    try {
      parseCatalogDocument(assembled);
    } catch (error) {
      const detail =
        error instanceof z.ZodError
          ? error.issues
              .slice(0, 5)
              .map((issue) => issue.message)
              .join("; ")
          : error instanceof Error
            ? error.message
            : String(error);
      refuse(
        `Catalog document at ${commitSha} failed ops-model validation: ${detail}`,
      );
    }
    const document = CatalogDocumentSchema.safeParse(assembled);
    if (!document.success)
      refuse(
        `Catalog document at ${commitSha} failed Delivery contract validation: ${document.error.issues
          .slice(0, 5)
          .map((issue) => issue.message)
          .join("; ")}`,
      );
    return document.data;
  };
}
