import { z } from "zod";
import {
  UpsertPointItemSchema,
  type FindingSeverity,
  type SecurityPointSummary,
  type UpsertPointItem,
} from "@shepherdjerred/security/contract";
import { findStalePoints } from "#lib/security/stale.ts";
import type { SecurityCommandContext } from "./context.ts";
import {
  formatConnection,
  formatDeleted,
  formatPointDetail,
  formatPointList,
  formatProject,
  formatProjectList,
  formatStaleReport,
  formatSubmodule,
  formatSubmoduleList,
  formatSummary,
  ok,
  type SecurityResult,
  type SecuritySummaryReport,
  type StaleCommandReport,
} from "./format.ts";
import {
  SecurityUsageError,
  clearable,
  parseExposure,
  parseJsonRecord,
  parseLane,
  parsePointStatus,
  positiveInt,
  readJsonInput,
  requirePositional,
  requireValue,
  signedInt,
  singleOption,
  textInput,
  type SecurityOptions,
} from "./options.ts";

const BATCH_UPSERT_CHUNK_SIZE = 500;

const BatchPointsFileSchema = z.union([
  z.array(UpsertPointItemSchema).min(1),
  z.object({ points: z.array(UpsertPointItemSchema).min(1) }),
  UpsertPointItemSchema,
]);

export async function summaryCommand(
  context: SecurityCommandContext,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(
    options.project ?? positionals[0],
    "--project <slug>",
  );
  const [surface, openFindings, recentScans] = await Promise.all([
    context.api.attackSurfaceMap(projectSlug),
    context.api.listFindings({
      projectSlug,
      statuses: ["open", "in_progress"],
      limit: 500,
    }),
    context.api.listScans({ projectSlug, limit: 5 }),
  ]);

  const counts: Record<FindingSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  for (const finding of openFindings) {
    counts[finding.severity] += 1;
  }

  const report: SecuritySummaryReport = {
    project: surface.project,
    kpis: surface.kpis,
    submodules: surface.submodules.map((sub) => ({
      slug: sub.slug,
      name: sub.name,
      exposure: sub.exposure,
      coveragePercent: sub.coveragePercent,
      verifiedCount: sub.verifiedCount,
      staleCount: sub.staleCount,
      unverifiedCount: sub.unverifiedCount,
      totalCount: sub.totalCount,
      openFindingCount: sub.openFindingCount,
    })),
    openFindingsBySeverity: {
      ...counts,
      total: openFindings.length,
    },
    recentScans,
    learningsCount: surface.project.learningCount,
  };

  return ok(report, formatSummary(report));
}

async function upsertProjectAction(
  context: SecurityCommandContext,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const slug = requireValue(options.slug, "--slug");
  const name = requireValue(options.name, "--name");
  const description = await textInput(
    options.description,
    options["description-file"],
    "description",
    context.readStdin,
  );
  const repoUrl = clearable(options["repo-url"]);
  const project = await context.api.upsertProject({
    actor: await context.actor(),
    slug,
    name,
    ...(repoUrl === undefined ? {} : { repoUrl }),
    ...(options["default-branch"] === undefined
      ? {}
      : { defaultBranch: options["default-branch"] }),
    ...(description === undefined ? {} : { description }),
  });
  return ok(project, formatProject(project));
}

export async function projectsCommand(
  context: SecurityCommandContext,
  action: string | undefined,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  switch (action ?? "") {
    case "list": {
      const projects = await context.api.listProjects();
      return ok(projects, formatProjectList(projects));
    }
    case "get": {
      const slug = requireValue(
        options.slug ?? positionals[0],
        "toolkit security projects get <slug>",
      );
      const project = await context.api.getProject(slug);
      return ok(project, formatProject(project));
    }
    case "upsert":
      return upsertProjectAction(context, options);
    case "delete": {
      const slug = requireValue(
        options.slug ?? positionals[0],
        "toolkit security projects delete <slug>",
      );
      const deleted = await context.api.deleteProject({
        actor: await context.actor(),
        slug,
      });
      return ok(deleted, formatDeleted("project", deleted));
    }
    default:
      throw new SecurityUsageError(
        `Unknown projects action "${action ?? ""}"; use list, get, upsert, or delete`,
      );
  }
}

async function upsertSubmoduleAction(
  context: SecurityCommandContext,
  projectSlug: string,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const slug = requireValue(options.slug, "--slug");
  const name = requireValue(options.name, "--name");
  const exposure = parseExposure(options.exposure);
  const sortOrder = signedInt(options["sort-order"], "--sort-order");
  const description = await textInput(
    options.description,
    options["description-file"],
    "description",
    context.readStdin,
  );
  const pathGlobs = options["path-glob"];
  const submodule = await context.api.upsertSubmodule({
    actor: await context.actor(),
    projectSlug,
    slug,
    name,
    ...(exposure === undefined ? {} : { exposure }),
    ...(description === undefined ? {} : { description }),
    ...(pathGlobs === undefined ? {} : { pathGlobs }),
    ...(sortOrder === undefined ? {} : { sortOrder }),
  });
  return ok(submodule, formatSubmodule(submodule));
}

export async function submodulesCommand(
  context: SecurityCommandContext,
  action: string | undefined,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(options.project, "--project");
  switch (action ?? "") {
    case "list": {
      const submodules = await context.api.listSubmodules(projectSlug);
      return ok(submodules, formatSubmoduleList(submodules));
    }
    case "upsert":
      return upsertSubmoduleAction(context, projectSlug, options);
    case "delete": {
      const slug = requireValue(
        options.slug ?? positionals[0],
        "toolkit security submodules delete <slug> --project <slug>",
      );
      const deleted = await context.api.deleteSubmodule({
        actor: await context.actor(),
        projectSlug,
        slug,
      });
      return ok(deleted, formatDeleted("submodule", deleted));
    }
    default:
      throw new SecurityUsageError(
        `Unknown submodules action "${action ?? ""}"; use list, upsert, or delete`,
      );
  }
}

function parseBatchPointItems(raw: unknown): UpsertPointItem[] {
  const parsed = BatchPointsFileSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SecurityUsageError(
      `Invalid points JSON: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "value"} ${issue.message}`).join("; ")}`,
    );
  }
  const value = parsed.data;
  if (Array.isArray(value)) return value;
  return "points" in value ? value.points : [value];
}

async function buildSinglePointItem(
  context: SecurityCommandContext,
  options: SecurityOptions,
): Promise<UpsertPointItem> {
  const submoduleSlug = requireValue(options.submodule, "--submodule");
  const lane = parseLane(requireValue(options.lane, "--lane"));
  if (lane === undefined) {
    throw new SecurityUsageError("--lane is required");
  }
  const title = requireValue(options.title, "--title");
  const filePath = requireValue(options["file-path"], "--file-path");
  const status = parsePointStatus(singleOption(options.status, "--status"));
  const lineStart = positiveInt(options["line-start"], "--line-start");
  const lineEnd = positiveInt(options["line-end"], "--line-end");
  const description = await textInput(
    options.description,
    options["description-file"],
    "description",
    context.readStdin,
  );
  const notes = await textInput(
    options.notes,
    options["notes-file"],
    "notes",
    context.readStdin,
  );
  const metadata = parseJsonRecord(options["metadata-json"], "--metadata-json");
  const symbol = clearable(options.symbol);
  const verifiedCommit = clearable(options["verified-commit"]);

  return UpsertPointItemSchema.parse({
    submoduleSlug,
    ...(options["submodule-name"] === undefined
      ? {}
      : { submoduleName: options["submodule-name"] }),
    ...(options.key === undefined ? {} : { key: options.key }),
    lane,
    title,
    filePath,
    ...(symbol === undefined ? {} : { symbol }),
    ...(lineStart === undefined ? {} : { lineStart }),
    ...(lineEnd === undefined ? {} : { lineEnd }),
    ...(status === undefined ? {} : { status }),
    ...(verifiedCommit === undefined ? {} : { verifiedCommit }),
    ...(description === undefined ? {} : { description }),
    ...(notes === undefined ? {} : { notes }),
    ...(metadata === undefined ? {} : { metadata }),
  });
}

async function listPointsAction(
  context: SecurityCommandContext,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(options.project, "--project");
  const lane = parseLane(options.lane);
  const status = parsePointStatus(singleOption(options.status, "--status"));
  const limit = positiveInt(options.limit, "--limit");
  const points = await context.api.listPoints({
    projectSlug,
    ...(options.submodule === undefined
      ? {}
      : { submoduleSlug: options.submodule }),
    ...(lane === undefined ? {} : { lane }),
    ...(status === undefined ? {} : { status }),
    ...(options.search === undefined ? {} : { search: options.search }),
    ...(limit === undefined ? {} : { limit }),
  });
  return ok(points, formatPointList(points));
}

async function upsertPointsAction(
  context: SecurityCommandContext,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(options.project, "--project");
  let items: UpsertPointItem[];
  if (options.file === undefined) {
    items = [await buildSinglePointItem(context, options)];
  } else {
    if (
      options.submodule !== undefined ||
      options.lane !== undefined ||
      options.title !== undefined ||
      options["file-path"] !== undefined
    ) {
      throw new SecurityUsageError(
        "Use --file or individual point flags, not both",
      );
    }
    const raw = await readJsonInput(options.file, context.readStdin);
    items = parseBatchPointItems(raw);
  }

  const actor = await context.actor();
  const saved: SecurityPointSummary[] = [];
  for (
    let offset = 0;
    offset < items.length;
    offset += BATCH_UPSERT_CHUNK_SIZE
  ) {
    const chunk = items.slice(offset, offset + BATCH_UPSERT_CHUNK_SIZE);
    const batch = await context.api.upsertPoints({
      actor,
      projectSlug,
      points: chunk,
    });
    saved.push(...batch);
  }
  return ok(saved, formatPointList(saved));
}

async function connectPointsAction(
  context: SecurityCommandContext,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(options.project, "--project");
  const fromPointId = requireValue(options.from, "--from");
  const toPointId = requireValue(options.to, "--to");
  const conn = await context.api.connectPoints({
    actor: await context.actor(),
    projectSlug,
    fromPointId,
    toPointId,
    ...(options.relation === undefined ? {} : { relation: options.relation }),
    ...(options.note === undefined ? {} : { note: options.note }),
  });
  return ok(conn, formatConnection(conn));
}

export async function pointsCommand(
  context: SecurityCommandContext,
  action: string | undefined,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  switch (action ?? "") {
    case "list":
      return listPointsAction(context, options);
    case "get": {
      const id = requirePositional(
        positionals,
        "toolkit security points get <id>",
      );
      const point = await context.api.getPoint(id);
      return ok(point, formatPointDetail(point));
    }
    case "upsert":
      return upsertPointsAction(context, options);
    case "delete": {
      const id = requirePositional(
        positionals,
        "toolkit security points delete <id>",
      );
      const deleted = await context.api.deletePoint({
        actor: await context.actor(),
        id,
      });
      return ok(deleted, formatDeleted("point", deleted));
    }
    case "connect":
      return connectPointsAction(context, options);
    case "disconnect": {
      const id = requirePositional(
        positionals,
        "toolkit security points disconnect <connectionId>",
      );
      const deleted = await context.api.disconnectPoints({
        actor: await context.actor(),
        id,
      });
      return ok(deleted, formatDeleted("connection", deleted));
    }
    default:
      throw new SecurityUsageError(
        `Unknown points action "${action ?? ""}"; use list, get, upsert, delete, connect, or disconnect`,
      );
  }
}

export async function staleCommand(
  context: SecurityCommandContext,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(
    options.project ?? positionals[0],
    "--project <slug>",
  );
  const repoRoot = await context.resolveRepoRoot(options["repo-root"]);
  const verifiedPoints = await context.api.listPoints({
    projectSlug,
    status: "verified",
    limit: 1000,
  });
  const analysis = await findStalePoints(
    verifiedPoints,
    repoRoot,
    context.gitDiff,
  );

  const STALE_MARK_BATCH_SIZE = 500;
  let markedCount = 0;
  const markedPointIds: string[] = [];
  if (options.mark && analysis.stalePoints.length > 0) {
    const actor = await context.actor();
    const allIds = analysis.stalePoints.map((point) => point.id);
    for (let i = 0; i < allIds.length; i += STALE_MARK_BATCH_SIZE) {
      const batch = allIds.slice(i, i + STALE_MARK_BATCH_SIZE);
      const markedResult = await context.api.markPointsStale({
        actor,
        projectSlug,
        pointIds: batch,
        ...(options.reason === undefined ? {} : { reason: options.reason }),
      });
      markedCount += markedResult.updatedCount;
      markedPointIds.push(...markedResult.pointIds);
    }
  }

  const report: StaleCommandReport = {
    projectSlug,
    repoRoot,
    stalePoints: analysis.stalePoints,
    changedFilesByCommit: analysis.changedFilesByCommit,
    unknownCommits: analysis.unknownCommits,
    marked: options.mark,
    markedCount,
    markedPointIds,
  };
  return ok(report, formatStaleReport(report));
}
