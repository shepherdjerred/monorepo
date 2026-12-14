#!/usr/bin/env bun
/** Inventory first-party hosted services without confusing configuration with live proof. */
import path from "node:path";
import { z } from "zod";
import { CANONICAL_PROJECTS } from "../../packages/errors/src/infrastructure/seed-projects.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CATALOG = "packages/ops-model/catalog-document.json";
const INVENTORY = "scripts/checks/error-reporting-inventory.json";

const Component = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("gap") }),
  z.strictObject({ kind: z.literal("unverified"), reason: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("project"),
    project: z.string().min(1),
    source: z.string().min(1),
  }),
  z.strictObject({ kind: z.literal("excluded"), reason: z.string().min(1) }),
]);
const Entry = z.union([
  Component,
  z.strictObject({
    kind: z.literal("components"),
    components: z.record(z.string().min(1), Component),
  }),
]);
const Inventory = z.record(z.string(), Entry);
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

type Entry = z.infer<typeof Entry>;
type Component = z.infer<typeof Component>;
type Catalog = z.infer<typeof Catalog>;
type Findings = { errors: string[]; gaps: string[] };
type CheckContext = {
  projects: ReadonlySet<string>;
  sourceExists: (source: string) => boolean;
  findings: Findings;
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

function checkComponent(
  id: string,
  entry: Component,
  { projects, sourceExists, findings: { errors, gaps } }: CheckContext,
): void {
  switch (entry.kind) {
    case "unverified": {
      gaps.push(`${id}: unverified — ${entry.reason}`);
      break;
    }
    case "gap": {
      gaps.push(`${id}: reporting path not established`);
      break;
    }
    case "project": {
      if (!projects.has(entry.project))
        errors.push(`${id}: unknown Errors project ${entry.project}`);
      if (
        !entry.source.startsWith("packages/") ||
        !entry.source.includes("/src/") ||
        entry.source.split("/").includes("..") ||
        entry.source.includes("\\")
      )
        errors.push(`${id}: reporting source must be within packages/**/src`);
      if (!sourceExists(entry.source))
        errors.push(`${id}: missing reporting source ${entry.source}`);
      break;
    }
    case "excluded": {
      break;
    }
  }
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
  sourceExists: (source: string) => boolean,
): Findings {
  const findings: Findings = { errors: [], gaps: [] };
  const context: CheckContext = { projects, sourceExists, findings };
  const services = new Set(serviceIds);
  for (const id of serviceIds) {
    checkInventoryEntry(id, entries[id], context);
  }
  for (const id of Object.keys(entries)) {
    if (!services.has(id))
      findings.errors.push(`${id}: stale inventory declaration`);
  }
  return findings;
}

export async function checkErrorReporting(root = ROOT) {
  const readJson = async (file: string): Promise<unknown> =>
    await Bun.file(path.join(root, file)).json();
  const [catalogRaw, inventoryRaw] = await Promise.all([
    readJson(CATALOG),
    readJson(INVENTORY),
  ]);
  const catalog = Catalog.parse(catalogRaw);
  const entries = Inventory.parse(inventoryRaw);
  const sources = await Promise.all(
    Object.values(entries)
      .flatMap((entry) =>
        entry.kind === "components" ? Object.values(entry.components) : [entry],
      )
      .map(async (entry) =>
        entry.kind === "project"
          ? ([
              entry.source,
              await Bun.file(path.join(root, entry.source)).exists(),
            ] as const)
          : undefined,
      ),
  );
  const existingSources = new Set(
    sources.flatMap((source) => (source?.[1] === true ? [source[0]] : [])),
  );
  const result = inventoryFindings(
    hostedFirstPartyServices(catalog),
    entries,
    new Set(CANONICAL_PROJECTS.map((project) => project.slug)),
    (source) => existingSources.has(source),
  );
  return { ...result, count: Object.keys(entries).length };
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
      `Classified ${String(result.count)} hosted services; ${String(result.gaps.length)} reporting gaps or incomplete component audits remain. Live delivery requires separate verification.`,
    );
}
