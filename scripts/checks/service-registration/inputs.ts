import path from "node:path";
import { z } from "zod";
import { parseImageTargetsPolicy } from "../../../packages/ops-model/src/images/image-targets.ts";
import { catalogEnvironmentOf } from "@shepherdjerred/ops-model/delivery-catalog/migration.ts";
import {
  ORDINARY_DELIVERY_ENVIRONMENTS,
  SPECIALIZED_DELIVERY_ENVIRONMENTS,
} from "../../../packages/homelab/src/delivery-target-policy.ts";
import { DEFAULT_BAKE_PATH } from "../../../ci/scripts/images/bake/config.ts";

export const REPOSITORY_ROOT = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
);

export const CATALOG = "packages/ops-model/catalog-document.json";
export const IMAGE_REGISTRY =
  "packages/version-catalog/src/image-registry.json";
export const IMAGE_TARGETS = "packages/ops-model/src/image-targets.json";
export const SMOKE_COMMANDS = "ci/scripts/images/smoke-app-in-image.ts";
export const HELM_ROOT = "packages/homelab/src/cdk8s/helm";
export const RECIPE_ROOT = "packages/delivery/registrations/v2";
export const DELIVERY_POLICY = "packages/homelab/src/delivery-target-policy.ts";
export const EXEMPTIONS = "scripts/checks/service-registration-exemptions.json";

const ExemptionsSchema = z.strictObject({
  imagesBuiltOutsideBake: z.record(z.string(), z.string()),
  pendingPrivateImages: z.record(z.string(), z.string()),
  chartsWithoutRecipe: z.record(z.string(), z.string()),
  policyOnlyDelegations: z.record(z.string(), z.string()),
});

const BakeTargetsSchema = z.object({
  target: z.record(
    z.string(),
    z.object({
      context: z.string().optional(),
      dockerfile: z.string().optional(),
    }),
  ),
});

const CatalogSchema = z.looseObject({
  services: z.array(
    z.looseObject({
      id: z.string(),
      package: z.string().optional(),
      components: z
        .array(z.looseObject({ name: z.string(), producer: z.string() }))
        .default([]),
    }),
  ),
  environments: z.array(z.looseObject({ id: z.string() })),
  legacy: z.looseObject({
    deliveryDelegations: z.record(z.string(), z.string()),
  }),
});

const ImageRegistrySchema = z.looseObject({
  images: z.array(
    z.looseObject({
      name: z.string(),
      visibility: z.enum(["private", "public"]).optional(),
    }),
  ),
});

const RootPackageSchema = z.looseObject({ workspaces: z.array(z.string()) });
const RevisionRecordSchema = z.record(z.string(), z.unknown());

export type CatalogService = {
  id: string;
  package?: string | undefined;
  images: readonly string[];
  charts: readonly string[];
};

export type BakeTarget = { dockerfile: string; hasSmokeStage: boolean };

export type RegistrationInputs = {
  services: readonly CatalogService[];
  environments: readonly string[];
  deliveryDelegations: Readonly<Record<string, string>>;
  catalogEnvironmentOf: (environmentId: string) => string;
  registryImages: ReadonlySet<string>;
  privateRegistryImages?: ReadonlySet<string>;
  applicationTargets: ReadonlySet<string>;
  infrastructureTargets: ReadonlySet<string>;
  bakeTargets: ReadonlyMap<string, BakeTarget>;
  smokeCommands: ReadonlySet<string>;
  helmCharts: ReadonlySet<string>;
  recipeEnvironments: ReadonlySet<string>;
  recipeCharts: ReadonlySet<string>;
  policyDelegations: Readonly<Record<string, string>>;
  workspaces: ReadonlySet<string>;
  exemptions: {
    imagesBuiltOutsideBake: Readonly<Record<string, string>>;
    pendingPrivateImages: Readonly<Record<string, string>>;
    chartsWithoutRecipe: Readonly<Record<string, string>>;
    policyOnlyDelegations: Readonly<Record<string, string>>;
  };
};

export type Finding = { subject: string; item: string };

/** The published image targets in the generated Bake definition. */
export function parseBakeTargets(
  bake: string,
): Map<string, { dockerfile: string }> {
  const { target } = BakeTargetsSchema.parse(JSON.parse(bake));
  const targets = new Map<string, { dockerfile: string }>();
  for (const [name, recipe] of Object.entries(target)) {
    if (name.startsWith("_")) continue;
    targets.set(name, {
      dockerfile: path.join(
        recipe.context ?? ".",
        recipe.dockerfile ?? "Dockerfile",
      ),
    });
  }
  return targets;
}

/** Keys of the `commands` table in the in-image smoke harness. */
export function parseSmokeCommands(source: string): Set<string> {
  const table = /^const commands:.+?^\};/msu.exec(source)?.[0] ?? "";
  return new Set(
    [
      ...table.matchAll(
        /^ {2}"?([a-z0-9-]+)"?: (?:\{$|healthOnlySmoke\("\1", [\d_]+\),$)/gmu,
      ),
    ].flatMap((match) => (match[1] === undefined ? [] : [match[1]])),
  );
}

/** Every `chartComponent` in a recipe, including a compound recipe's parts. */
export function recipeChartComponents(value: unknown): string[] {
  if (Array.isArray(value))
    return value.flatMap((v) => recipeChartComponents(v));
  const rec = RevisionRecordSchema.safeParse(value);
  return rec.success
    ? Object.entries(rec.data).flatMap(([k, v]) =>
        k === "chartComponent" && typeof v === "string"
          ? [v]
          : recipeChartComponents(v),
      )
    : [];
}

function componentsOf(
  components: readonly { name: string; producer: string }[],
  kind: string,
): string[] {
  return components
    .filter(
      ({ name, producer }) =>
        producer === "first-party" && name.startsWith(`${kind}:`),
    )
    .map(({ name }) => name.slice(kind.length + 1));
}

const readText = (root: string, file: string) =>
  Bun.file(path.join(root, file)).text();
const readJson = async (root: string, file: string): Promise<unknown> =>
  JSON.parse(await readText(root, file));

export async function loadImageTargets(root: string = REPOSITORY_ROOT) {
  const policy = parseImageTargetsPolicy(await readJson(root, IMAGE_TARGETS));
  return {
    IMAGE_TARGET_REGISTRY: Object.fromEntries(
      Object.entries(policy.applications).map(([name, owner]) => [
        name,
        { owner },
      ]),
    ),
    INFRASTRUCTURE_IMAGE_TARGETS: policy.infrastructure,
  };
}

export async function loadRegistrationInputs(
  root: string = REPOSITORY_ROOT,
): Promise<RegistrationInputs> {
  const [
    catalogRaw,
    registryRaw,
    pkgRaw,
    exemptionsRaw,
    imageTargets,
    bakeText,
    smokeText,
  ] = await Promise.all([
    readJson(root, CATALOG),
    readJson(root, IMAGE_REGISTRY),
    readJson(root, "package.json"),
    readJson(root, EXEMPTIONS),
    loadImageTargets(root),
    readText(root, DEFAULT_BAKE_PATH),
    readText(root, SMOKE_COMMANDS),
  ]);
  const catalog = CatalogSchema.parse(catalogRaw);
  const registry = ImageRegistrySchema.parse(registryRaw);
  const rootPackage = RootPackageSchema.parse(pkgRaw);
  const exemptions = ExemptionsSchema.parse(exemptionsRaw);
  const bakeTargets = new Map<string, BakeTarget>();
  for (const [name, { dockerfile }] of parseBakeTargets(bakeText)) {
    const file = Bun.file(path.join(root, dockerfile));
    bakeTargets.set(name, {
      dockerfile,
      hasSmokeStage:
        (await file.exists()) &&
        /^FROM \S+ AS smoke$/imu.test(await file.text()),
    });
  }
  const [helmCharts, recipeFiles] = await Promise.all([
    Array.fromAsync(
      new Bun.Glob("*/Chart.yaml").scan({ cwd: path.join(root, HELM_ROOT) }),
    ),
    Array.fromAsync(
      new Bun.Glob("**/recipe.json").scan({
        cwd: path.join(root, RECIPE_ROOT),
      }),
    ),
  ]);
  const recipes = await Promise.all(
    recipeFiles.map((file) => readJson(root, path.join(RECIPE_ROOT, file))),
  );
  return {
    services: catalog.services
      .map((s) => ({
        id: s.id,
        package: s.package,
        images: componentsOf(s.components, "image"),
        charts: componentsOf(s.components, "chart"),
      }))
      .filter((s) => s.images.length > 0 || s.charts.length > 0),
    environments: catalog.environments.map((e) => e.id),
    deliveryDelegations: catalog.legacy.deliveryDelegations,
    catalogEnvironmentOf,
    registryImages: new Set(registry.images.map((i) => i.name)),
    privateRegistryImages: new Set(
      registry.images
        .filter((i) => i.visibility === "private")
        .map((i) => i.name),
    ),
    applicationTargets: new Set(
      Object.keys(imageTargets.IMAGE_TARGET_REGISTRY),
    ),
    infrastructureTargets: new Set(imageTargets.INFRASTRUCTURE_IMAGE_TARGETS),
    bakeTargets,
    smokeCommands: parseSmokeCommands(smokeText),
    helmCharts: new Set(helmCharts.map((file) => path.dirname(file))),
    recipeEnvironments: new Set(
      recipeFiles.map((file) => path.dirname(file).replaceAll("\\", "/")),
    ),
    recipeCharts: new Set(
      recipes
        .flatMap((r) => recipeChartComponents(r))
        .filter((c) => c.startsWith("chart:"))
        .map((c) => c.slice("chart:".length)),
    ),
    policyDelegations: {
      ...ORDINARY_DELIVERY_ENVIRONMENTS,
      ...SPECIALIZED_DELIVERY_ENVIRONMENTS,
    },
    workspaces: new Set(rootPackage.workspaces),
    exemptions,
  };
}
