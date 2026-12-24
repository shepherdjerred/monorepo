import path from "node:path";
import { z } from "zod";
import { CatalogCoreSchema } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { renderServicesDocument } from "@shepherdjerred/ops-model/delivery-catalog/ops-view.ts";
import {
  activationConstant,
  serviceTailnetDomain,
} from "./new-service-activate-helpers.ts";
import { insertBefore } from "./new-service/registration-helpers.ts";

/**
 * Mechanical service activation (`--activate <name>` / `toolkit service activate <name>`):
 * automates every mechanical edit in `add-a-hosted-service.md` inside the
 * developer's worktree as a clean reviewable diff:
 *
 * 1. Flips `<NAME>_ACTIVE = false` -> `true` in `resources/<name>/index.ts`
 * 2. Updates `catalog-document.json` (`ops.argoApps`, `legacy.deploy`,
 *    `environments[<name>/prod]`, `legacy.deliveryDelegations[<name>]`)
 * 3. Regenerates `services.json` mechanically from `catalog-document.json`
 * 4. Creates `packages/delivery/registrations/ordinary/<name>/{environment,pipeline}.json`
 * 5. For web/console services: adds `platform-model.json` `tailnetServices`
 *    entry and swaps prepared inline `host` to `tailnetService("<host>")`
 * 6. Removes `<name>` from `chartsWithoutRecipe` in `service-registration-exemptions.json`
 * 7. Registers `<name>` in `scripts/checks/error-reporting-inventory.json`
 * 8. Provides deterministic helpers for inserting missing prerequisite edges
 *    and bumping immutable revision IDs on changed `registrations/v2` files.
 */

const CDK8S_RESOURCES = "packages/homelab/src/cdk8s/src/resources";
const CATALOG_PATH = "packages/ops-model/catalog-document.json";
const SERVICES_PATH = "packages/ops-model/services.json";
const PLATFORM_MODEL_PATH = "packages/homelab/src/platform-model.json";
const EXEMPTIONS_PATH = "scripts/checks/service-registration-exemptions.json";
const ERROR_INVENTORY_PATH = "scripts/checks/error-reporting-inventory.json";

const DocumentSchema = z.record(z.string(), z.unknown());

export type CatalogEdge = {
  readonly dependent: string;
  readonly prerequisite: string;
  readonly rule: "any-accepted" | "same-or-later-order-key";
};

export type ActivationPlan = {
  readonly name: string;
  readonly host: string | null;
  readonly files: readonly string[];
};

const PREPARED_HOST_BLOCK_PATTERN =
  /(?:\/\/[^\n]*\n\s*)*host:\s*\{\s*host:\s*"([a-z][a-z0-9-]*)",\s*namespace:\s*"[a-z][a-z0-9-]*",\s*exposure:\s*"ingress",?\s*\}/u;

/** Extracts the prepared tailnet host label from `resources/<name>/index.ts`, if any. */
export function extractPreparedHost(resourceSource: string): string | null {
  const match = PREPARED_HOST_BLOCK_PATTERN.exec(resourceSource);
  return match?.[1] ?? null;
}

/** Flips `<NAME>_ACTIVE` to `true` and replaces the prepared host literal with `tailnetService(...)`. */
export function activateResourceSource(
  source: string,
  name: string,
): { readonly source: string; readonly host: string | null } {
  const gate = activationConstant(name);
  const falseDecl = `export const ${gate} = false;`;
  const trueDecl = `export const ${gate} = true;`;
  if (!source.includes(falseDecl)) {
    throw new Error(
      `Expected \`${falseDecl}\` in resources/${name}/index.ts (is ${name} already active?)`,
    );
  }
  let next = source.replace(falseDecl, trueDecl);
  const host = extractPreparedHost(next);
  if (host !== null) {
    next = next.replace(
      PREPARED_HOST_BLOCK_PATTERN,
      `host: tailnetService("${host}")`,
    );
    if (!next.includes('from "homelab/src/platform-model.ts"')) {
      next = insertBefore(
        next,
        `import { firstPartyImageRecipe }`,
        `import { tailnetService } from "homelab/src/platform-model.ts";\n`,
        `resources/${name}/index.ts`,
      );
    }
  }
  return { source: next, host };
}

/** Updates `catalog-document.json` to activate `<name>/prod`. */
export function activateCatalogDocument(
  catalogText: string,
  name: string,
): string {
  const core = CatalogCoreSchema.parse(JSON.parse(catalogText));
  const serviceIndex = core.services.findIndex((svc) => svc.id === name);
  if (serviceIndex === -1) {
    throw new Error(`catalog-document.json does not declare service "${name}"`);
  }
  const envId = `${name}/prod`;
  if (core.environments.some((env) => env.id === envId)) {
    throw new Error(
      `catalog-document.json already declares environment "${envId}"`,
    );
  }

  const nextServices = core.services.map((svc) => {
    if (svc.id !== name) return svc;
    const argoApps = [...new Set([...(svc.ops?.argoApps ?? []), name])];
    return {
      ...svc,
      ops: {
        ...(svc.ops ?? { kind: "product" as const }),
        argoApps,
      },
      legacy: {
        deploy: [
          {
            name: "prod",
            versionKey: `shepherdjerred/${name}`,
            argoApp: name,
          },
        ],
      },
    };
  });

  const nextEnvironments = [
    ...core.environments,
    {
      id: envId,
      role: "durable" as const,
      lifecycle: "active" as const,
      approvalPolicy: "none" as const,
      automatic: true,
      // The ordinary pipeline registration already owns `<env>/1`.
      recipeRevisionId: `${envId}/2`,
      configurationRevisionId: `${envId}/1`,
    },
  ];

  const nextDelegations = Object.fromEntries(
    Object.entries({
      ...core.legacy?.deliveryDelegations,
      [name]: envId,
    }).toSorted(([a], [b]) => a.localeCompare(b)),
  );

  const updated = {
    ...core,
    services: nextServices,
    environments: nextEnvironments,
    legacy: {
      ...core.legacy,
      deliveryDelegations: nextDelegations,
    },
  };
  return JSON.stringify(updated, undefined, 2);
}

/** Adds `host` to `tailnetServices` in `packages/homelab/src/platform-model.json`. */
export function addTailnetServiceToPlatformModel(
  modelText: string,
  name: string,
  host: string,
): string {
  const model = DocumentSchema.parse(JSON.parse(modelText));
  const services = z
    .array(
      z.looseObject({
        host: z.string(),
        namespace: z.string(),
        exposure: z.string(),
      }),
    )
    .parse(model["tailnetServices"]);
  if (services.some((entry) => entry.host === host)) {
    throw new Error(
      `platform-model.json already declares tailnet host "${host}"`,
    );
  }
  const nextServices = [
    ...services,
    { host, namespace: name, exposure: "ingress" },
  ].toSorted((a, b) => a.host.localeCompare(b.host));
  return JSON.stringify(
    { ...model, tailnetServices: nextServices },
    undefined,
    2,
  );
}

/** Deletes `<name>` from `chartsWithoutRecipe` in `service-registration-exemptions.json`. */
export function removePreparedChartExemption(
  exemptionsText: string,
  name: string,
): string {
  const doc = DocumentSchema.parse(JSON.parse(exemptionsText));
  const charts = z
    .record(z.string(), z.string())
    .parse(doc["chartsWithoutRecipe"]);
  if (!(name in charts)) {
    return exemptionsText;
  }
  const nextCharts = Object.fromEntries(
    Object.entries(charts).filter(([key]) => key !== name),
  );
  return JSON.stringify(
    { ...doc, chartsWithoutRecipe: nextCharts },
    undefined,
    2,
  );
}

/** Adds `<name>` to `scripts/checks/error-reporting-inventory.json`. */
export function registerErrorReportingInventory(
  inventoryText: string,
  name: string,
  reportingSource: string,
): string {
  const inventory = DocumentSchema.parse(JSON.parse(inventoryText));
  if (name in inventory) {
    return inventoryText;
  }
  const entry = {
    kind: "components",
    components: {
      server: {
        kind: "project",
        project: name,
        source: reportingSource,
      },
    },
  };
  return JSON.stringify({ ...inventory, [name]: entry }, undefined, 2);
}

function ordinaryEnvironmentJson(name: string): string {
  return JSON.stringify(
    {
      id: `${name}/prod`,
      serviceId: name,
      name: "prod",
      application: name,
      pipelineRevisionId: `${name}/prod/1`,
      configurationRevision: `${name}/prod/1`,
      configuration: {},
      automatic: true,
    },
    undefined,
    2,
  );
}

function ordinaryPipelineJson(name: string, host: string | null): string {
  const base = {
    kind: "argocd",
    application: name,
    chartRepository: `https://charts.${serviceTailnetDomain()}`,
    chartName: name,
    chartComponent: `chart:${name}`,
    namespace: name,
    parameters: {},
    artifactParameters: {
      [`delivery.images.${name}`]: `image:${name}`,
    },
    ...(host === null
      ? {}
      : {
          verification: {
            url: `https://${host}.${serviceTailnetDomain()}/readyz`,
            expectedStatus: 200,
          },
        }),
  };
  return JSON.stringify(base, undefined, 2);
}

/**
 * Inserts missing prerequisite edges into `catalog-document.json` (deduplicated
 * by `(from, to)`). Used after `generate:catalog` reports newly derived edges.
 */
export function addCatalogEdges(
  catalogText: string,
  edges: readonly CatalogEdge[],
): { readonly text: string; readonly added: number } {
  const core = CatalogCoreSchema.parse(JSON.parse(catalogText));
  const existing = new Set(
    core.edges.map((edge) => `${edge.prerequisite}->${edge.dependent}`),
  );
  const additions = edges.filter(
    (edge) => !existing.has(`${edge.prerequisite}->${edge.dependent}`),
  );
  if (additions.length === 0) {
    return { text: catalogText, added: 0 };
  }
  // Code-unit order, dependent first, as catalog-inventory.test.ts derives it.
  const nextEdges = [...core.edges, ...additions].toSorted((a, b) =>
    `${a.dependent}\0${a.prerequisite}` < `${b.dependent}\0${b.prerequisite}`
      ? -1
      : 1,
  );
  return {
    text: JSON.stringify({ ...core, edges: nextEdges }, undefined, 2),
    added: additions.length,
  };
}

/**
 * Increments immutable `<env>/<n>` revision IDs in `catalog-document.json` for
 * every modified `packages/delivery/registrations/v2/<service>/<env>/{recipe,configuration}.json`
 * path (e.g. `argocd/prod` configuration when a new Application grants RBAC).
 */
export function bumpRevisionIdsForV2Paths(
  catalogText: string,
  changedV2Paths: readonly string[],
): { readonly text: string; readonly bumped: readonly string[] } {
  const core = CatalogCoreSchema.parse(JSON.parse(catalogText));
  const recipeTargets = new Set<string>();
  const configTargets = new Set<string>();
  for (const relPath of changedV2Paths) {
    const match =
      /^packages\/delivery\/registrations\/v2\/([^/]+\/[^/]+)\/(recipe|configuration)\.json$/u.exec(
        relPath,
      );
    if (match === null) continue;
    const envId = match[1];
    const kind = match[2];
    if (envId === undefined) continue;
    if (kind === "recipe") recipeTargets.add(envId);
    if (kind === "configuration") configTargets.add(envId);
  }

  const bumped: string[] = [];
  const bump = (revId: string): string => {
    const match = /^(.+\/)(\d+)$/u.exec(revId);
    if (match?.[1] === undefined || match[2] === undefined) {
      throw new Error(`Cannot bump non-numeric revision id ${revId}`);
    }
    const next = `${match[1]}${String(Number(match[2]) + 1)}`;
    bumped.push(`${revId} -> ${next}`);
    return next;
  };

  const nextEnvironments = core.environments.map((env) => ({
    ...env,
    recipeRevisionId: recipeTargets.has(env.id)
      ? bump(env.recipeRevisionId)
      : env.recipeRevisionId,
    configurationRevisionId: configTargets.has(env.id)
      ? bump(env.configurationRevisionId)
      : env.configurationRevisionId,
  }));

  if (bumped.length === 0) {
    return { text: catalogText, bumped: [] };
  }
  return {
    text: JSON.stringify(
      { ...core, environments: nextEnvironments },
      undefined,
      2,
    ),
    bumped,
  };
}

async function detectReportingSource(
  root: string,
  name: string,
): Promise<string> {
  const candidates = [
    `packages/${name}/src/observability.ts`,
    `packages/${name}/src/index.ts`,
    `packages/${name}/src/main.rs`,
  ];
  for (const candidate of candidates) {
    if (await Bun.file(path.join(root, candidate)).exists()) {
      return candidate;
    }
  }
  return `packages/${name}/src/index.ts`;
}

/**
 * Applies all mechanical file edits required to activate a prepared service in
 * `root`, returning the sorted list of created/updated paths and detected host.
 */
export async function activateService(
  root: string,
  name: string,
  formatFile: (file: string, text: string) => Promise<string>,
): Promise<ActivationPlan> {
  const resourcePath = `${CDK8S_RESOURCES}/${name}/index.ts`;
  const resourceAbs = path.join(root, resourcePath);
  if (!(await Bun.file(resourceAbs).exists())) {
    throw new Error(`Service resource file not found: ${resourcePath}`);
  }

  const resourceResult = activateResourceSource(
    await Bun.file(resourceAbs).text(),
    name,
  );
  const nextCatalog = activateCatalogDocument(
    await Bun.file(path.join(root, CATALOG_PATH)).text(),
    name,
  );
  const nextServices = JSON.stringify(
    renderServicesDocument(CatalogCoreSchema.parse(JSON.parse(nextCatalog))),
    undefined,
    2,
  );
  const nextExemptions = removePreparedChartExemption(
    await Bun.file(path.join(root, EXEMPTIONS_PATH)).text(),
    name,
  );

  const edits: Record<string, string> = {
    [resourcePath]: resourceResult.source,
    [CATALOG_PATH]: nextCatalog,
    [SERVICES_PATH]: nextServices,
    [EXEMPTIONS_PATH]: nextExemptions,
    [`packages/delivery/registrations/ordinary/${name}/environment.json`]:
      ordinaryEnvironmentJson(name),
    [`packages/delivery/registrations/ordinary/${name}/pipeline.json`]:
      ordinaryPipelineJson(name, resourceResult.host),
  };

  if (resourceResult.host !== null) {
    const modelFile = path.join(root, PLATFORM_MODEL_PATH);
    if (await Bun.file(modelFile).exists()) {
      edits[PLATFORM_MODEL_PATH] = addTailnetServiceToPlatformModel(
        await Bun.file(modelFile).text(),
        name,
        resourceResult.host,
      );
    }
  }

  const errorInventoryFile = path.join(root, ERROR_INVENTORY_PATH);
  if (await Bun.file(errorInventoryFile).exists()) {
    const reportingSource = await detectReportingSource(root, name);
    edits[ERROR_INVENTORY_PATH] = registerErrorReportingInventory(
      await Bun.file(errorInventoryFile).text(),
      name,
      reportingSource,
    );
  }

  for (const [file, content] of Object.entries(edits)) {
    await Bun.write(path.join(root, file), await formatFile(file, content), {
      createPath: true,
    });
  }

  return {
    name,
    host: resourceResult.host,
    files: Object.keys(edits).toSorted(),
  };
}
