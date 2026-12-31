import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { hasPackageContent } from "../compliance/workspace-metadata.ts";

type WorkloadMatrixEntry = {
  readonly workspace: string;
  readonly workloadClass: string;
  readonly runsIn?: string;
};

const UnverifiedAllowlistEntrySchema = z.strictObject({
  id: z.string().min(1),
  reason: z.string().min(1),
  owner: z.string().min(1),
  removalCondition: z.string().min(1),
});
export const UnverifiedAllowlistSchema = z.array(
  UnverifiedAllowlistEntrySchema,
);
export type UnverifiedAllowlistEntry = z.infer<
  typeof UnverifiedAllowlistEntrySchema
>;

const SOURCE_FILE_EXTENSION =
  /\.(?:ts|tsx|js|jsx|astro|rs|go|java|swift|cs|php)$/u;

/**
 * Call-site patterns proving a declared reporting source actually starts or
 * sends to Errors (not merely a package dependency, import, or unused class).
 */
const STARTUP_CALL_PATTERNS: readonly RegExp[] = [
  /\bSentry\.init\s*\(/u,
  /\bSentry\.captureEvent\s*\(/u,
  /\bsentry::init\s*\(/u,
  /\binitStaticBrowserErrors\s*\(/u,
  /\binitConsoleBrowserErrors\s*\(/u,
  /\binitConsoleErrorReporting\s*\(/u,
  /\binitServerErrorReporting\s*\(/u,
  /\brunWithServerErrors\s*\(/u,
  /\brunWithConsoleErrorReporting\s*\(/u,
  /\bconsoleErrorReporter\s*\(/u,
  /\breportingServerOptions\s*\(/u,
  /\breportingOptionsFromEnv\s*\(/u,
  /\breportingBrowserOptions\s*\(/u,
  /\berrorsServerOptions\s*\(/u,
  /\berrorsBrowserOptions\s*\(/u,
  /\bbugsinkServerOptions\s*\(/u,
  /\bbugsinkBrowserOptions\s*\(/u,
  /\breportStaticErrors\s*\(/u,
  /\breportStaticErrorsOnDemand\s*\(/u,
  /\breportServerError\s*\(/u,
  /\bcreateConsoleServer\s*\(/u,
  /\bcreateErrorReporter\s*\(/u,
  /\binitializeGameObservability\s*\(/u,
  /\binitializeErrorReporting\s*\(/u,
  /\binitErrorReporting\s*\(/u,
  /\bsetupErrorReporting\s*\(/u,
  /\binitSentry\s*\(/u,
  /\binitBugsink\s*\(/u,
  /\binitializeBugsink\s*\(/u,
  /\bstart_error_reporting\s*\(/u,
  /\berrors_rust::[\w:]+/u,
  /\berrorsgo\.[A-Z]\w*/u,
  /\bStormErrors\.start\s*\(/u,
  /\bnew\s+FirstPartyErrorsClient\s*\(/u,
  /\bFirstPartyErrorsClient\.start\s*\(/u,
  /\bErrorsEnvelopeClient\s*\(/u,
  /\bErrorsEnvelopeClient\.start\s*\(/u,
  /\brunCliWithErrorReporting\s*\(/u,
  /\bTaskNotesErrorReporting\.start\s*\(/u,
];

const ComponentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("gap") }),
  z.strictObject({ kind: z.literal("unverified"), reason: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("project"),
    project: z.string().min(1),
    source: z.string().min(1),
  }),
  z.strictObject({ kind: z.literal("excluded"), reason: z.string().min(1) }),
]);
export const EntrySchema = z.union([
  ComponentSchema,
  z.strictObject({
    kind: z.literal("components"),
    components: z.record(z.string().min(1), ComponentSchema),
  }),
]);
export const WorkloadsSchema = z.record(z.string(), ComponentSchema);

type Component = z.infer<typeof ComponentSchema>;
export type Entry = z.infer<typeof EntrySchema>;
export type Findings = { errors: string[]; gaps: string[] };

export type CheckContext = {
  projects: ReadonlySet<string>;
  sourceExists: (source: string) => boolean;
  readSource: ((source: string) => string | undefined) | undefined;
  findings: Findings;
  unverifiedIds: string[];
  verifiedSources: Set<string>;
};

function stripComments(source: string): string {
  return source
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/(^|[^:\\])\/\/.*$/gmu, "$1");
}

/** True when `sourceText` contains a real Errors startup/init/capture call. */
export function hasErrorReportingStartupCall(sourceText: string): boolean {
  const code = stripComments(sourceText);
  return STARTUP_CALL_PATTERNS.some((pattern) => pattern.test(code));
}

/** True when `source` is a safe relative source-code path inside `packages/`. */
function isValidReportingSourcePath(source: string): boolean {
  return (
    source.startsWith("packages/") &&
    !source.split("/").includes("..") &&
    !source.includes("\\") &&
    SOURCE_FILE_EXTENSION.test(source)
  );
}

export function checkComponent(
  id: string,
  entry: Component,
  context: CheckContext,
): void {
  const { projects, sourceExists, readSource, findings } = context;
  switch (entry.kind) {
    case "unverified": {
      context.unverifiedIds.push(id);
      findings.gaps.push(`${id}: unverified — ${entry.reason}`);
      break;
    }
    case "gap": {
      findings.gaps.push(`${id}: reporting path not established`);
      break;
    }
    case "project": {
      if (!projects.has(entry.project))
        findings.errors.push(`${id}: unknown Errors project ${entry.project}`);
      if (!isValidReportingSourcePath(entry.source))
        findings.errors.push(
          `${id}: reporting source must be a source file within packages/`,
        );
      if (!sourceExists(entry.source)) {
        findings.errors.push(`${id}: missing reporting source ${entry.source}`);
        break;
      }
      context.verifiedSources.add(entry.source);
      if (readSource !== undefined) {
        const text = readSource(entry.source);
        if (text === undefined || !hasErrorReportingStartupCall(text)) {
          findings.errors.push(
            `${id}: missing error-reporting startup/init call in ${entry.source}`,
          );
        }
      }
      break;
    }
    case "excluded": {
      break;
    }
  }
}

export function recordUnverifiedAllowlistFindings(
  unverifiedIds: readonly string[],
  allowlist: readonly UnverifiedAllowlistEntry[],
  errors: string[],
): void {
  const byId = new Map<string, UnverifiedAllowlistEntry>();
  for (const entry of allowlist) {
    if (
      entry.id.trim() === "" ||
      entry.reason.trim() === "" ||
      entry.owner.trim() === "" ||
      entry.removalCondition.trim() === ""
    ) {
      errors.push(
        `Allowlist entry "${entry.id}" must provide non-empty id, reason, owner, and removalCondition`,
      );
      continue;
    }
    if (byId.has(entry.id)) {
      errors.push(`Duplicate allowlist entry "${entry.id}"`);
      continue;
    }
    byId.set(entry.id, entry);
  }
  const observed = new Set(unverifiedIds);
  for (const id of [...observed].filter((item) => !byId.has(item)).toSorted()) {
    errors.push(
      `${id}: unverified entry is not in UNVERIFIED_ERROR_REPORTING_ALLOWLIST (new unverified entries are forbidden)`,
    );
  }
  for (const entry of allowlist
    .filter((item) => !observed.has(item.id))
    .toSorted((a, b) => a.id.localeCompare(b.id))) {
    errors.push(
      `${entry.id}: stale entry in UNVERIFIED_ERROR_REPORTING_ALLOWLIST (remove it now that it is verified or excluded)`,
    );
  }
}

export function collectHostedProjectSources(
  entries: Readonly<Record<string, Entry>>,
): string[] {
  return Object.values(entries)
    .flatMap((entry) =>
      entry.kind === "components" ? Object.values(entry.components) : [entry],
    )
    .flatMap((component) =>
      component.kind === "project" ? [component.source] : [],
    );
}

/** Discover top-level `packages/*` directories not represented in `CAPABILITY_MATRIX`. */
export async function discoverNonWorkspacePackageDirs(
  root: string,
  matrix: readonly WorkloadMatrixEntry[],
): Promise<string[]> {
  const packagesDir = path.join(root, "packages");
  let entries;
  try {
    entries = await readdir(packagesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const inMatrix = new Set(matrix.map((entry) => entry.workspace));
  const candidates = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}`)
    .filter(
      (dir) =>
        !inMatrix.has(dir) &&
        !matrix.some((entry) => entry.workspace.startsWith(`${dir}/`)),
    )
    .toSorted();
  const discovered = await Promise.all(
    candidates.map(async (dir) =>
      (await hasPackageContent(path.join(root, dir))) ? dir : undefined,
    ),
  );
  return discovered.flatMap((dir) => (dir === undefined ? [] : [dir]));
}

function checkWorkloadDeclaration(
  target: string,
  missingMessage: string,
  workloads: Readonly<Record<string, Component>>,
  context: CheckContext,
): void {
  const decl = workloads[target];
  if (decl === undefined) {
    context.findings.errors.push(missingMessage);
  } else {
    checkComponent(target, decl, context);
  }
}

type WorkloadFindingsInput = {
  readonly matrix: readonly WorkloadMatrixEntry[];
  readonly nonWorkspaceDirs: readonly string[];
  readonly hostedInventory: Readonly<Record<string, Entry>>;
  readonly workloads: Readonly<Record<string, Component>>;
  readonly projects: ReadonlySet<string>;
  readonly sourceExists: (source: string) => boolean;
  readonly readSource?: (source: string) => string | undefined;
};

/**
 * Verify every non-library `CAPABILITY_MATRIX` workspace and every non-workspace
 * `packages/*` directory is classified (either via hosted inventory, `runsIn`,
 * or an explicit entry in `scripts/checks/error-reporting/workloads.json`).
 */
export function workloadFindings(input: WorkloadFindingsInput): {
  findings: Findings;
  unverifiedIds: string[];
  verifiedSources: Set<string>;
  classifiedCount: number;
} {
  const findings: Findings = { errors: [], gaps: [] };
  const unverifiedIds: string[] = [];
  const verifiedSources = new Set<string>();
  const context: CheckContext = {
    projects: input.projects,
    sourceExists: input.sourceExists,
    readSource: input.readSource,
    findings,
    unverifiedIds,
    verifiedSources,
  };

  const hostedSources = collectHostedProjectSources(input.hostedInventory);
  const coveredByHosted = (workspace: string): boolean =>
    hostedSources.some((source) => source.startsWith(`${workspace}/`));
  const coveredByRunsIn = (entry: WorkloadMatrixEntry): boolean =>
    entry.runsIn !== undefined &&
    (coveredByHosted(entry.runsIn) || entry.runsIn in input.workloads);

  const requiredWorkloads = new Set<string>();
  let classifiedCount = 0;

  for (const entry of input.matrix) {
    if (entry.workloadClass === "library") continue;
    classifiedCount += 1;
    if (coveredByHosted(entry.workspace) || coveredByRunsIn(entry)) continue;
    requiredWorkloads.add(entry.workspace);
    checkWorkloadDeclaration(
      entry.workspace,
      `${entry.workspace}: unclassified ${entry.workloadClass} workspace; report to Errors or classify in error-reporting-workloads.json`,
      input.workloads,
      context,
    );
  }

  for (const dir of input.nonWorkspaceDirs) {
    classifiedCount += 1;
    if (coveredByHosted(dir)) continue;
    requiredWorkloads.add(dir);
    checkWorkloadDeclaration(
      dir,
      `${dir}: unclassified non-workspace package directory; report to Errors or classify in error-reporting-workloads.json`,
      input.workloads,
      context,
    );
  }

  for (const key of Object.keys(input.workloads)) {
    if (!requiredWorkloads.has(key)) {
      findings.errors.push(
        `${key}: stale workload declaration in error-reporting-workloads.json`,
      );
    }
  }

  return { findings, unverifiedIds, verifiedSources, classifiedCount };
}
