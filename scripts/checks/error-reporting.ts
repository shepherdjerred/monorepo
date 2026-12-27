#!/usr/bin/env bun
/** Inventory first-party hosted services, workspaces, and standalone packages for Errors coverage. */
import path from "node:path";
import { z } from "zod";
import { CANONICAL_PROJECTS } from "../../packages/errors/src/infrastructure/seed-projects.ts";
import {
  checkComponent,
  collectHostedProjectSources,
  discoverNonWorkspacePackageDirs,
  EntrySchema,
  recordUnverifiedAllowlistFindings,
  UnverifiedAllowlistSchema,
  workloadFindings,
  WorkloadsSchema,
  type CheckContext,
  type Entry,
  type Findings,
  type UnverifiedAllowlistEntry,
} from "./error-reporting/workloads.ts";
import { CAPABILITY_MATRIX } from "./platform-conventions/matrix.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CATALOG = "packages/ops-model/catalog-document.json";
const INVENTORY = "scripts/checks/error-reporting-inventory.json";
const WORKLOADS = "scripts/checks/error-reporting/workloads.json";
const UNVERIFIED_ALLOWLIST =
  "scripts/checks/error-reporting/unverified-allowlist.json";

const Inventory = z.record(z.string(), EntrySchema);
const Catalog = z.object({
  services: z.array(
    z.object({
      id: z.string(),
      lifecycle: z.string(),
      components: z.array(z.object({ name: z.string(), producer: z.string() })),
    }),
  ),
  environments: z.array(z.object({ id: z.string() })),
});

type Catalog = z.infer<typeof Catalog>;

type InventoryCheckOptions = {
  readonly sourceExists: (source: string) => boolean;
  readonly readSource?: (source: string) => string | undefined;
  readonly unverifiedAllowlist?: readonly UnverifiedAllowlistEntry[];
};

/** Tofu archives are IaC release jobs, not continuously hosted services. */
export function hostedFirstPartyServices(catalog: Catalog): string[] {
  return catalog.services
    .filter(
      (service) =>
        service.lifecycle === "active" &&
        !service.id.startsWith("tofu-") &&
        catalog.environments.some((environment) =>
          environment.id.startsWith(`${service.id}/`),
        ) &&
        service.components.some(
          (component) =>
            (component.producer === "first-party" &&
              (component.name.startsWith("image:") ||
                component.name.startsWith("archive:"))) ||
            (component.producer === "reference" &&
              component.name.startsWith("image:")),
        ),
    )
    .map((service) => service.id);
}

function checkInventoryEntry(
  id: string,
  entry: Entry | undefined,
  context: CheckContext,
): void {
  const { errors, gaps } = context.findings;
  if (entry === undefined) errors.push(`${id}: missing inventory declaration`);
  else if (entry.kind === "components") {
    if (Object.keys(entry.components).length === 0)
      errors.push(`${id}: no component declarations`);
    for (const [name, component] of Object.entries(entry.components)) {
      checkComponent(`${id}/${name}`, component, context);
    }
  } else {
    checkComponent(id, entry, context);
    if (entry.kind === "project")
      gaps.push(`${id}: other components not audited`);
  }
}

export function inventoryFindings(
  serviceIds: readonly string[],
  entries: Readonly<Record<string, Entry>>,
  projects: ReadonlySet<string>,
  sourceOrOptions: ((source: string) => boolean) | InventoryCheckOptions,
): Findings {
  const options: InventoryCheckOptions =
    typeof sourceOrOptions === "function"
      ? { sourceExists: sourceOrOptions }
      : sourceOrOptions;
  const findings: Findings = { errors: [], gaps: [] };
  const unverifiedIds: string[] = [];
  const context: CheckContext = {
    projects,
    sourceExists: options.sourceExists,
    readSource: options.readSource,
    findings,
    unverifiedIds,
    verifiedSources: new Set(),
  };
  const services = new Set(serviceIds);
  for (const id of serviceIds) {
    checkInventoryEntry(id, entries[id], context);
  }
  for (const id of Object.keys(entries)) {
    if (!services.has(id))
      findings.errors.push(`${id}: stale inventory declaration`);
  }
  if (options.unverifiedAllowlist !== undefined) {
    recordUnverifiedAllowlistFindings(
      unverifiedIds,
      options.unverifiedAllowlist,
      findings.errors,
    );
  }
  return findings;
}

export async function checkErrorReporting(root = ROOT) {
  const readJson = async (file: string): Promise<unknown> =>
    await Bun.file(path.join(root, file)).json();
  const [catalogRaw, inventoryRaw, workloadsRaw, allowlistRaw] =
    await Promise.all([
      readJson(CATALOG),
      readJson(INVENTORY),
      readJson(WORKLOADS),
      readJson(UNVERIFIED_ALLOWLIST),
    ]);
  const catalog = Catalog.parse(catalogRaw);
  const entries = Inventory.parse(inventoryRaw);
  const workloads = WorkloadsSchema.parse(workloadsRaw);
  const unverifiedAllowlist = UnverifiedAllowlistSchema.parse(allowlistRaw);

  const allSources = new Set<string>([
    ...collectHostedProjectSources(entries),
    ...Object.values(workloads).flatMap((component) =>
      component.kind === "project" ? [component.source] : [],
    ),
  ]);

  const sourceContents = new Map<string, string>();
  await Promise.all(
    [...allSources].map(async (source) => {
      const file = Bun.file(path.join(root, source));
      if (await file.exists()) {
        sourceContents.set(source, await file.text());
      }
    }),
  );

  const projects = new Set(CANONICAL_PROJECTS.map((project) => project.slug));
  const sourceExists = (source: string): boolean => sourceContents.has(source);
  const readSource = (source: string): string | undefined =>
    sourceContents.get(source);

  const hostedFindings = inventoryFindings(
    hostedFirstPartyServices(catalog),
    entries,
    projects,
    { sourceExists, readSource },
  );

  const nonWorkspaceDirs = await discoverNonWorkspacePackageDirs(
    root,
    CAPABILITY_MATRIX,
  );
  const workloadResult = workloadFindings({
    matrix: CAPABILITY_MATRIX,
    nonWorkspaceDirs,
    hostedInventory: entries,
    workloads,
    projects,
    sourceExists,
    readSource,
  });

  const hostedUnverifiedIds = Object.entries(entries).flatMap(([id, entry]) => {
    if (entry.kind === "components") {
      return Object.entries(entry.components).flatMap(([name, comp]) =>
        comp.kind === "unverified" ? [`${id}/${name}`] : [],
      );
    }
    return entry.kind === "unverified" ? [id] : [];
  });
  const allUnverifiedIds = [
    ...hostedUnverifiedIds,
    ...workloadResult.unverifiedIds,
  ];
  const errors = [...hostedFindings.errors, ...workloadResult.findings.errors];
  const gaps = [...hostedFindings.gaps, ...workloadResult.findings.gaps];

  recordUnverifiedAllowlistFindings(
    allUnverifiedIds,
    unverifiedAllowlist,
    errors,
  );

  return {
    errors,
    gaps,
    count: Object.keys(entries).length,
    workloadCount: workloadResult.classifiedCount,
    verifiedSourcesCount: sourceContents.size,
    unverifiedCount: allUnverifiedIds.length,
  };
}

if (import.meta.main) {
  const strict = process.argv.slice(2).includes("--strict");
  const result = await checkErrorReporting();
  for (const finding of [...result.errors, ...result.gaps])
    console.error(finding);
  if (result.errors.length > 0 || (strict && result.gaps.length > 0))
    process.exitCode = 1;
  else
    console.log(
      `Classified ${String(result.count)} hosted services and ${String(result.workloadCount)} non-library/standalone packages (${String(result.verifiedSourcesCount)} startup sources verified); ${String(result.unverifiedCount)} allowlisted unverified items remain. Live delivery requires separate verification.`,
    );
}
