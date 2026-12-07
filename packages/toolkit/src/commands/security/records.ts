import { z } from "zod";
import {
  UpsertFindingInputSchema,
  type FindingDetail,
  type FindingSeverity,
  type FindingStatus,
  type UpsertFindingInput,
} from "@shepherdjerred/security/contract";
import type { SecurityCommandContext } from "./context.ts";
import {
  formatDeleted,
  formatFindingDetail,
  formatFindingList,
  formatLearning,
  formatLearningList,
  formatScan,
  formatScanList,
  ok,
  type SecurityResult,
} from "./format.ts";
import {
  SecurityUsageError,
  clearable,
  parseFindingSeverity,
  parseFindingStatus,
  parseJsonRecord,
  parseReproductionStatus,
  positiveInt,
  readJsonInput,
  requirePositional,
  requireValue,
  singleOption,
  textInput,
  type SecurityOptions,
} from "./options.ts";

const RawFindingEntrySchema = z.record(z.string(), z.unknown());
const FindingsArraySchema = z.array(RawFindingEntrySchema).min(1);
const WrappedFindingsSchema = z.object({
  findings: FindingsArraySchema,
});

function parsePointIdList(
  raw: readonly string[] | undefined,
): string[] | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  if (raw.length === 1 && raw[0]?.trim().toLowerCase() === "none") return [];
  return raw.map((id) => id.trim()).filter((id) => id !== "");
}

function parseFindingSeverities(
  raw: readonly string[] | undefined,
): FindingSeverity[] | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  return raw.map((value) => {
    const parsed = parseFindingSeverity(value);
    if (parsed === undefined) {
      throw new SecurityUsageError(`Invalid --severity: ${value}`);
    }
    return parsed;
  });
}

function parseFindingStatuses(
  raw: readonly string[] | undefined,
): FindingStatus[] | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  return raw.map((value) => {
    const parsed = parseFindingStatus(value);
    if (parsed === undefined) {
      throw new SecurityUsageError(`Invalid --status: ${value}`);
    }
    return parsed;
  });
}

function extractRawFindingEntries(raw: unknown): {
  readonly isBatch: boolean;
  readonly entries: Record<string, unknown>[];
} {
  const asArray = FindingsArraySchema.safeParse(raw);
  if (asArray.success) return { isBatch: true, entries: asArray.data };
  const asWrapped = WrappedFindingsSchema.safeParse(raw);
  if (asWrapped.success) {
    return { isBatch: true, entries: asWrapped.data.findings };
  }
  const asSingle = RawFindingEntrySchema.safeParse(raw);
  if (asSingle.success) return { isBatch: false, entries: [asSingle.data] };
  throw new SecurityUsageError(
    "--file must contain a JSON finding object, a JSON array of findings, or { findings: [...] }",
  );
}

function parseBatchFindingItems(
  raw: unknown,
  projectSlug: string,
  actor: UpsertFindingInput["actor"],
): { readonly isBatch: boolean; readonly items: UpsertFindingInput[] } {
  const { isBatch, entries } = extractRawFindingEntries(raw);
  const items = entries.map((entry) => {
    const fileProject = entry["projectSlug"];
    if (
      typeof fileProject === "string" &&
      fileProject.trim() !== "" &&
      fileProject !== projectSlug
    ) {
      throw new SecurityUsageError(
        `Finding file specifies projectSlug "${fileProject}", which conflicts with --project "${projectSlug}"`,
      );
    }
    return UpsertFindingInputSchema.parse({
      ...entry,
      projectSlug,
      actor,
    });
  });
  return { isBatch, items };
}

async function readFindingTexts(
  context: SecurityCommandContext,
  options: SecurityOptions,
) {
  const [description, reproduction, notes] = await Promise.all([
    textInput(
      options.description,
      options["description-file"],
      "description",
      context.readStdin,
    ),
    textInput(
      options.reproduction,
      options["reproduction-file"],
      "reproduction",
      context.readStdin,
    ),
    textInput(options.notes, options["notes-file"], "notes", context.readStdin),
  ]);
  return { description, reproduction, notes };
}

async function readSharedFindingFields(
  context: SecurityCommandContext,
  options: SecurityOptions,
) {
  const texts = await readFindingTexts(context, options);
  const status = parseFindingStatus(singleOption(options.status, "--status"));
  const reproductionStatus = parseReproductionStatus(
    options["reproduction-status"],
  );
  const pointIds = parsePointIdList(options["point-id"]);
  const submoduleSlug = clearable(options.submodule);
  const cwe = clearable(options.cwe);
  const commit = clearable(options.commit);
  const trackerIssueKey = clearable(options["tracker-issue"]);

  return {
    ...(submoduleSlug === undefined ? {} : { submoduleSlug }),
    ...(cwe === undefined ? {} : { cwe }),
    ...(options.impact === undefined ? {} : { impact: options.impact }),
    ...(texts.description === undefined
      ? {}
      : { description: texts.description }),
    ...(texts.reproduction === undefined
      ? {}
      : { reproduction: texts.reproduction }),
    ...(reproductionStatus === undefined ? {} : { reproductionStatus }),
    ...(status === undefined ? {} : { status }),
    ...(commit === undefined ? {} : { commit }),
    ...(trackerIssueKey === undefined ? {} : { trackerIssueKey }),
    ...(texts.notes === undefined ? {} : { notes: texts.notes }),
    ...(pointIds === undefined ? {} : { pointIds }),
  };
}

async function listFindingsAction(
  context: SecurityCommandContext,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const statuses = parseFindingStatuses(options.status);
  const severities = parseFindingSeverities(options.severity);
  const limit = positiveInt(options.limit, "--limit");
  const statusFilter =
    statuses === undefined
      ? {}
      : statuses.length === 1
        ? { status: statuses[0] }
        : { statuses };
  const severityFilter =
    severities === undefined
      ? {}
      : severities.length === 1
        ? { severity: severities[0] }
        : { severities };
  const findings = await context.api.listFindings({
    ...(options.project === undefined ? {} : { projectSlug: options.project }),
    ...(options.submodule === undefined
      ? {}
      : { submoduleSlug: options.submodule }),
    ...statusFilter,
    ...severityFilter,
    ...(options.category === undefined ? {} : { category: options.category }),
    ...(options.search === undefined ? {} : { search: options.search }),
    ...(options.focus ? { focusMode: true } : {}),
    ...(limit === undefined ? {} : { limit }),
  });
  return ok(findings, formatFindingList(findings));
}

async function upsertFindingFromFile(
  context: SecurityCommandContext,
  projectSlug: string,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const hasInlineFlags =
    options.title !== undefined ||
    (options.severity !== undefined && options.severity.length > 0) ||
    options.category !== undefined;
  if (hasInlineFlags) {
    throw new SecurityUsageError(
      "Use --file or individual finding flags, not both",
    );
  }
  const actor = await context.actor();
  const raw = await readJsonInput(
    requireValue(options.file, "--file"),
    context.readStdin,
  );
  const { isBatch, items } = parseBatchFindingItems(raw, projectSlug, actor);
  const saved: FindingDetail[] = [];
  for (const item of items) {
    saved.push(await context.api.upsertFinding(item));
  }
  if (isBatch) {
    return ok(saved, formatFindingList(saved));
  }
  const single = saved[0];
  if (single === undefined) {
    throw new SecurityUsageError("No finding was upserted");
  }
  return ok(single, formatFindingDetail(single));
}

async function upsertFindingAction(
  context: SecurityCommandContext,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(options.project, "--project");
  if (options.file !== undefined) {
    return upsertFindingFromFile(context, projectSlug, options);
  }
  const title = requireValue(options.title, "--title");
  const severityRaw = requireValue(
    singleOption(options.severity, "--severity"),
    "--severity",
  );
  const severity = parseFindingSeverity(severityRaw);
  if (severity === undefined) {
    throw new SecurityUsageError("--severity is required");
  }
  const category = requireValue(options.category, "--category");
  const shared = await readSharedFindingFields(context, options);
  const scanId = clearable(options["scan-id"]);
  const fingerprint = clearable(options.fingerprint);

  const finding = await context.api.upsertFinding({
    actor: await context.actor(),
    projectSlug,
    title,
    severity,
    category,
    ...shared,
    ...(scanId === undefined ? {} : { scanId }),
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
  return ok(finding, formatFindingDetail(finding));
}

async function updateFindingAction(
  context: SecurityCommandContext,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  const ref = requirePositional(
    positionals,
    "toolkit security findings update <ref>",
  );
  const severity = parseFindingSeverity(
    singleOption(options.severity, "--severity"),
  );
  const shared = await readSharedFindingFields(context, options);
  const finding = await context.api.updateFinding({
    actor: await context.actor(),
    ref,
    ...(options.title === undefined ? {} : { title: options.title }),
    ...(severity === undefined ? {} : { severity }),
    ...(options.category === undefined ? {} : { category: options.category }),
    ...shared,
  });
  return ok(finding, formatFindingDetail(finding));
}

export async function findingsCommand(
  context: SecurityCommandContext,
  action: string | undefined,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  switch (action ?? "") {
    case "list":
      return listFindingsAction(context, options);
    case "get": {
      const ref = requirePositional(
        positionals,
        "toolkit security findings get <ref>",
      );
      const finding = await context.api.getFinding(ref);
      return ok(finding, formatFindingDetail(finding));
    }
    case "upsert":
      return upsertFindingAction(context, options);
    case "update":
      return updateFindingAction(context, positionals, options);
    case "delete": {
      const ref = requirePositional(
        positionals,
        "toolkit security findings delete <ref>",
      );
      const deleted = await context.api.deleteFinding({
        actor: await context.actor(),
        ref,
      });
      return ok(deleted, formatDeleted("finding", deleted));
    }
    default:
      throw new SecurityUsageError(
        `Unknown findings action "${action ?? ""}"; use list, get, upsert, update, or delete`,
      );
  }
}

async function logScanAction(
  context: SecurityCommandContext,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(options.project, "--project");
  const title = requireValue(options.title, "--title");
  const prNumber = positiveInt(options.pr, "--pr");
  const summary = await textInput(
    options.summary,
    options["summary-file"],
    "summary",
    context.readStdin,
  );
  const stats = parseJsonRecord(options["stats-json"], "--stats-json");
  const commit = clearable(options.commit);
  const finishedAt = clearable(options["finished-at"]);
  const scan = await context.api.logScan({
    actor: await context.actor(),
    projectSlug,
    title,
    ...(options.kind === undefined ? {} : { kind: options.kind }),
    ...(commit === undefined ? {} : { commit }),
    ...(prNumber === undefined ? {} : { prNumber }),
    ...(options.scope === undefined ? {} : { scope: options.scope }),
    ...(summary === undefined ? {} : { summary }),
    ...(stats === undefined ? {} : { stats }),
    ...(options["started-at"] === undefined
      ? {}
      : { startedAt: options["started-at"] }),
    ...(finishedAt === undefined ? {} : { finishedAt }),
  });
  return ok(scan, formatScan(scan));
}

export async function scansCommand(
  context: SecurityCommandContext,
  action: string | undefined,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  switch (action ?? "") {
    case "list": {
      const projectSlug = requireValue(options.project, "--project");
      const limit = positiveInt(options.limit, "--limit");
      const scans = await context.api.listScans({
        projectSlug,
        ...(limit === undefined ? {} : { limit }),
      });
      return ok(scans, formatScanList(scans));
    }
    case "get": {
      const id = requirePositional(
        positionals,
        "toolkit security scans get <id>",
      );
      const scan = await context.api.getScan(id);
      return ok(scan, formatScan(scan));
    }
    case "log":
      return logScanAction(context, options);
    case "delete": {
      const id = requirePositional(
        positionals,
        "toolkit security scans delete <id>",
      );
      const deleted = await context.api.deleteScan({
        actor: await context.actor(),
        id,
      });
      return ok(deleted, formatDeleted("scan", deleted));
    }
    default:
      throw new SecurityUsageError(
        `Unknown scans action "${action ?? ""}"; use list, get, log, or delete`,
      );
  }
}

async function upsertLearningAction(
  context: SecurityCommandContext,
  id: string | undefined,
  options: SecurityOptions,
): Promise<SecurityResult> {
  const projectSlug = requireValue(options.project, "--project");
  const title = requireValue(options.title, "--title");
  const body = await textInput(
    options.body,
    options["body-file"],
    "body",
    context.readStdin,
  );
  if (body === undefined || body.trim() === "") {
    throw new SecurityUsageError("--body or --body-file is required");
  }
  const submoduleSlug = clearable(options.submodule);
  const learning = await context.api.upsertLearning({
    actor: await context.actor(),
    ...(id === undefined ? {} : { id }),
    projectSlug,
    title,
    body,
    ...(submoduleSlug === undefined ? {} : { submoduleSlug }),
    ...(options.tag === undefined ? {} : { tags: options.tag }),
  });
  return ok(learning, formatLearning(learning));
}

export async function learningsCommand(
  context: SecurityCommandContext,
  action: string | undefined,
  positionals: readonly string[],
  options: SecurityOptions,
): Promise<SecurityResult> {
  switch (action ?? "") {
    case "list": {
      const projectSlug = requireValue(options.project, "--project");
      const tag = singleOption(options.tag, "--tag");
      const limit = positiveInt(options.limit, "--limit");
      const learnings = await context.api.listLearnings({
        projectSlug,
        ...(options.submodule === undefined
          ? {}
          : { submoduleSlug: options.submodule }),
        ...(tag === undefined ? {} : { tag }),
        ...(options.search === undefined ? {} : { search: options.search }),
        ...(limit === undefined ? {} : { limit }),
      });
      return ok(learnings, formatLearningList(learnings));
    }
    case "add":
      return upsertLearningAction(context, undefined, options);
    case "update": {
      const id = requirePositional(
        positionals,
        "toolkit security learnings update <id>",
      );
      return upsertLearningAction(context, id, options);
    }
    case "delete": {
      const id = requirePositional(
        positionals,
        "toolkit security learnings delete <id>",
      );
      const deleted = await context.api.deleteLearning({
        actor: await context.actor(),
        id,
      });
      return ok(deleted, formatDeleted("learning", deleted));
    }
    default:
      throw new SecurityUsageError(
        `Unknown learnings action "${action ?? ""}"; use list, add, update, or delete`,
      );
  }
}
