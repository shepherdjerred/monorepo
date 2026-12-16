import { z } from "zod";
import { CatalogCoreSchema } from "@shepherdjerred/ops-model/delivery-catalog/core.ts";
import { renderServicesDocument } from "@shepherdjerred/ops-model/delivery-catalog/ops-view.ts";
import {
  serviceActivationConstant,
  servicePascalCase,
  type ResolvedServiceScaffoldSpec,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";
import type { ErrorsProjectSeedInfo } from "./new-service/k8s.ts";
import {
  addConsoleRuleEntry,
  addFlagDeploymentEntry,
  addFlagUsageScope,
  addKnipGenerateDependency,
  addPackagesReadmeRow,
  addSeedProjectEntry,
  computeErrorsProjectSeed,
  insertBefore,
  smokeCommand,
} from "./new-service/registration-helpers.ts";

/**
 * The places outside its own files where `new-service.ts` registers a hosted
 * service, as deterministic edits to existing repository files.
 */

const CDK8S_SOURCE = "packages/homelab/src/cdk8s/src";
const DocumentSchema = z.record(z.string(), z.unknown());

export type RegistrationEdit = {
  file: string;
  json?: "expanded" | "compact";
  apply: (text: string) => string;
};

function stringEntry(entry: unknown): string {
  return z.string().parse(entry);
}
function entryId(entry: unknown): string {
  return z.looseObject({ id: z.string() }).parse(entry).id;
}
function entryKey(entry: unknown): string {
  return z.looseObject({ key: z.string() }).parse(entry).key;
}
function entryName(entry: unknown): string {
  return z.looseObject({ name: z.string() }).parse(entry).name;
}

/** Adds `entry` to the list under `key` of a JSON document. */
function addToList(
  text: string,
  edit: {
    file: string;
    key: string;
    entry: unknown;
    identify: (entry: unknown) => string;
    sorted?: boolean;
  },
): string {
  const document = DocumentSchema.parse(JSON.parse(text));
  const list = z.array(z.unknown()).parse(document[edit.key]);
  const ids = list.map((entry) => edit.identify(entry));
  const added = edit.identify(edit.entry);
  if (ids.includes(added)) {
    throw new Error(`${edit.file} already declares ${added} in ${edit.key}`);
  }
  const after = edit.sorted === true ? ids.findIndex((id) => id > added) : -1;
  return JSON.stringify({
    ...document,
    [edit.key]: list.toSpliced(
      after === -1 ? list.length : after,
      0,
      edit.entry,
    ),
  });
}

function catalogService({ name, title, errors }: ResolvedServiceScaffoldSpec) {
  return {
    id: name,
    title,
    package: name,
    lifecycle: "active",
    selfHosted: false,
    group: name,
    components: [
      { name: `image:${name}`, producer: "first-party" },
      { name: `chart:${name}`, producer: "first-party" },
    ],
    ops: {
      kind: "product",
      namespaces: [name],
      ...(errors ? { bugsinkProjects: [name] } : {}),
    },
    legacy: {
      rootReleaseExclusions: { [name]: "inactive" },
      charts: [name],
    },
  };
}

function exemptPreparedChart(text: string, name: string): string {
  const document = DocumentSchema.parse(JSON.parse(text));
  const charts = z
    .record(z.string(), z.string())
    .parse(document["chartsWithoutRecipe"]);
  const pending =
    document["pendingPrivateImages"] === undefined
      ? undefined
      : z
          .record(z.string(), z.string())
          .parse(document["pendingPrivateImages"]);
  const nextPending =
    pending === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(pending).filter(([key]) => key !== name),
        );
  return JSON.stringify({
    ...document,
    ...(nextPending === undefined ? {} : { pendingPrivateImages: nextPending }),
    chartsWithoutRecipe: {
      ...charts,
      [name]: `prepared service: ${serviceActivationConstant(name)} is false, so no Application renders and no recipe exists until activation`,
    },
  });
}

function addOrReuseImageRegistryEntry(
  text: string,
  name: string,
  visibility: "private" | "public",
): string {
  const document = DocumentSchema.parse(JSON.parse(text));
  const list = z
    .array(
      z.looseObject({ name: z.string(), visibility: z.string().optional() }),
    )
    .parse(document["images"]);
  const existing = list.find((entry) => entry.name === name);
  if (existing !== undefined) {
    if (visibility === "private" && existing.visibility === "private") {
      return text;
    }
    throw new Error(
      `image-registry.json already declares ${name} with visibility ${JSON.stringify(existing.visibility)}`,
    );
  }
  return addToList(text, {
    file: "image-registry.json",
    key: "images",
    entry: { name, visibility },
    identify: entryName,
    sorted: true,
  });
}

function assertImageUnownedInCatalog(
  text: string,
  name: string,
  file: string,
): void {
  const document = DocumentSchema.parse(JSON.parse(text));
  const services = z
    .array(
      z.looseObject({
        id: z.string(),
        components: z.array(z.looseObject({ name: z.string() })).optional(),
      }),
    )
    .parse(document["services"]);
  const owner = services.find(
    (service) =>
      service.components?.some(
        (component) => component.name === `image:${name}`,
      ) === true,
  );
  if (owner !== undefined) {
    throw new Error(
      `${file} already declares image:${name} (owned by ${owner.id})`,
    );
  }
}

/** Mechanically derives `packages/ops-model/services.json` from `catalog-document.json`. */
export function deriveServicesJsonFromCatalog(catalogText: string): string {
  const core = CatalogCoreSchema.parse(JSON.parse(catalogText));
  return JSON.stringify(renderServicesDocument(core), undefined, 2);
}

/** Every edit to an existing file for a hosted service, in application order. */
export function registrationEdits(
  options: ResolvedServiceScaffoldSpec,
  errorsSeed?: ErrorsProjectSeedInfo,
): readonly RegistrationEdit[] {
  const { name, title, kind, runtime, database, flags, errors, visibility } =
    options;
  const pascal = servicePascalCase(name);
  const catalog = "packages/ops-model/catalog-document.json";

  const edits: RegistrationEdit[] = [
    {
      file: "package.json",
      json: "compact",
      apply: (text) =>
        addToList(text, {
          file: "package.json",
          key: "workspaces",
          entry: `packages/${name}`,
          identify: stringEntry,
          sorted: true,
        }),
    },
    {
      file: "packages/README.md",
      apply: (text) => addPackagesReadmeRow(text, options),
    },
    {
      file: "packages/version-catalog/src/image-registry.json",
      json: "compact",
      apply: (text) => addOrReuseImageRegistryEntry(text, name, visibility),
    },
    {
      file: "packages/ops-model/src/image-targets.json",
      json: "compact",
      apply: (text) => {
        const document = DocumentSchema.parse(JSON.parse(text));
        const applications = z
          .record(z.string(), z.string())
          .parse(document["applications"]);
        const infrastructure = z
          .array(z.string())
          .parse(document["infrastructure"]);
        if (name in applications || infrastructure.includes(name)) {
          throw new Error(`image-targets.json already declares ${name}`);
        }
        return JSON.stringify({
          ...document,
          applications: { ...applications, [name]: `@shepherdjerred/${name}` },
        });
      },
    },
    {
      file: "ci/scripts/images/smoke-app-in-image.ts",
      apply: (text) =>
        insertBefore(
          text,
          "};\n\n/** The command and environment the in-image runner executes for `target`. */",
          smokeCommand(options),
          "smoke-app-in-image.ts",
        ),
    },
    {
      file: catalog,
      json: "expanded",
      apply: (text) => {
        assertImageUnownedInCatalog(text, name, catalog);
        return addToList(
          addToList(text, {
            file: catalog,
            key: "groups",
            entry: { id: name, title, kind: "product", package: name },
            identify: entryId,
          }),
          {
            file: catalog,
            key: "services",
            entry: catalogService(options),
            identify: entryId,
          },
        );
      },
    },
    {
      file: "scripts/checks/service-registration-exemptions.json",
      json: "expanded",
      apply: (text) => exemptPreparedChart(text, name),
    },
    {
      file: `${CDK8S_SOURCE}/setup-charts.ts`,
      apply: (text) =>
        insertBefore(
          insertBefore(
            text,
            "/**\n * Sets up all charts",
            `import { create${pascal}Chart } from "./cdk8s-charts/${name}.ts";\n\n`,
            "setup-charts.ts",
          ),
          "  // Must run last: reads the probe registry",
          `  create${pascal}Chart(app);\n\n`,
          "setup-charts.ts",
        ),
    },
    {
      file: `${CDK8S_SOURCE}/cdk8s-charts/apps.ts`,
      apply: (text) =>
        insertBefore(
          insertBefore(
            text,
            "export async function createAppsChart",
            `import { create${pascal}App } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/apps/${name}.ts";\n\n`,
            "apps.ts",
          ),
          "  // ArgoCD AppProject",
          `  create${pascal}App(chart);\n\n`,
          "apps.ts",
        ),
    },
  ];

  if (kind === "console") {
    edits.push({
      file: "scripts/checks/console-stack-rules.ts",
      apply: (text) => addConsoleRuleEntry(text, options),
    });
  }

  if (errors) {
    edits.push({
      file: "packages/errors/src/infrastructure/seed-projects.ts",
      apply: (text) =>
        addSeedProjectEntry(
          text,
          options,
          errorsSeed ?? computeErrorsProjectSeed(text, name),
        ),
    });
  }

  if (flags) {
    edits.push(
      {
        file: "packages/feature-flags/src/deployments.ts",
        apply: (text) => addFlagDeploymentEntry(text, name),
      },
      {
        file: "packages/feature-flags/src/managed-flag-inventory.json",
        json: "expanded",
        apply: (text) =>
          addToList(text, {
            file: "managed-flag-inventory.json",
            key: "namespaces",
            entry: {
              key: name,
              name: title,
              description: `${title} feature flags.`,
            },
            identify: entryKey,
          }),
      },
      {
        file: "scripts/generate/flag-usage-scopes.json",
        json: "expanded",
        apply: (text) => addFlagUsageScope(text, name),
      },
    );
  }

  if (database === "postgres" && runtime === "bun") {
    edits.push({
      file: "turbo.json",
      apply: (text) => addKnipGenerateDependency(text, name),
    });
  }

  return edits;
}
