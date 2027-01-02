/** Row <-> domain mapping for Prisma. Text enum columns are parsed with Zod. */
import { z } from "zod";
import {
  ActorKindSchema,
  ActorMetadataSchema,
  ExposureLevelSchema,
  FindingSeveritySchema,
  FindingDecisionSchema,
  FindingStatusSchema,
  PointStatusSchema,
  ReproductionStatusSchema,
  SecurityLaneSchema,
} from "#shared/contract.ts";
import { Prisma } from "#generated/prisma/client.ts";
import type {
  ActorRecord,
  FindingRecord,
  JsonObject,
  LearningRecord,
  PointConnectionRecord,
  ProjectRecord,
  ScanRecord,
  SecurityPointRecord,
  SubmoduleRecord,
} from "#infrastructure/repository.ts";

export const FINDING_INCLUDE = {
  points: { select: { pointId: true } },
} as const satisfies Prisma.FindingInclude;

export type FindingRow = Prisma.FindingGetPayload<{
  include: typeof FINDING_INCLUDE;
}>;

const NullableActorMetadataSchema = ActorMetadataSchema.nullable();
const NullableJsonObjectSchema = z.record(z.string(), z.json()).nullable();
const InputJsonObjectSchema = z.record(z.string(), z.json());

export function toInputJsonOrDbNull(
  value: JsonObject | null,
): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === null ? Prisma.DbNull : InputJsonObjectSchema.parse(value);
}

export function toActorRecord(
  row: Prisma.ActorGetPayload<Record<string, never>>,
): ActorRecord {
  const { id, key, kind, name, metadata, lastSeenAt } = row;
  return {
    id,
    key,
    kind: ActorKindSchema.parse(kind),
    name,
    metadata: NullableActorMetadataSchema.parse(metadata),
    lastSeenAt,
  };
}

export function toProjectRecord(row: {
  id: string;
  slug: string;
  name: string;
  repoUrl: string | null;
  defaultBranch: string;
  description: string;
  createdAt: Date;
  updatedAt: Date;
}): ProjectRecord {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    repoUrl: row.repoUrl,
    defaultBranch: row.defaultBranch,
    description: row.description,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toSubmoduleRecord(row: {
  id: string;
  projectId: string;
  slug: string;
  name: string;
  description: string;
  exposure: string;
  pathGlobs: string[];
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}): SubmoduleRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    exposure: ExposureLevelSchema.parse(row.exposure),
    pathGlobs: [...row.pathGlobs],
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toSecurityPointRecord(row: {
  id: string;
  projectId: string;
  submoduleId: string;
  key: string;
  lane: string;
  title: string;
  description: string;
  filePath: string;
  symbol: string | null;
  lineStart: number | null;
  lineEnd: number | null;
  status: string;
  verifiedCommit: string | null;
  verifiedAt: Date | null;
  verifiedByActorId: string | null;
  notes: string;
  metadata: Prisma.JsonValue;
  createdAt: Date;
  updatedAt: Date;
}): SecurityPointRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    submoduleId: row.submoduleId,
    key: row.key,
    lane: SecurityLaneSchema.parse(row.lane),
    title: row.title,
    description: row.description,
    filePath: row.filePath,
    symbol: row.symbol,
    lineStart: row.lineStart,
    lineEnd: row.lineEnd,
    status: PointStatusSchema.parse(row.status),
    verifiedCommit: row.verifiedCommit,
    verifiedAt: row.verifiedAt,
    verifiedByActorId: row.verifiedByActorId,
    notes: row.notes,
    metadata: NullableJsonObjectSchema.parse(row.metadata),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toPointConnectionRecord(row: {
  id: string;
  projectId: string;
  fromPointId: string;
  toPointId: string;
  relation: string;
  note: string;
  createdAt: Date;
}): PointConnectionRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    fromPointId: row.fromPointId,
    toPointId: row.toPointId,
    relation: row.relation,
    note: row.note,
    createdAt: row.createdAt,
  };
}

export function toFindingRecord(row: FindingRow): FindingRecord {
  return {
    decisions: FindingDecisionSchema.array().parse(row.decisions),
    ...(row.evidenceKey === null ? {} : { evidenceKey: row.evidenceKey }),
    reassessmentRequested: row.reassessmentRequested,
    id: row.id,
    number: row.number,
    projectId: row.projectId,
    submoduleId: row.submoduleId,
    scanId: row.scanId,
    fingerprint: row.fingerprint,
    title: row.title,
    severity: FindingSeveritySchema.parse(row.severity),
    category: row.category,
    cwe: row.cwe,
    impact: row.impact,
    description: row.description,
    reproduction: row.reproduction,
    reproductionStatus: ReproductionStatusSchema.parse(row.reproductionStatus),
    status: FindingStatusSchema.parse(row.status),
    commit: row.commit,
    trackerIssueKey: row.trackerIssueKey,
    notes: row.notes,
    pointIds: row.points.map((link) => link.pointId),
    createdByActorId: row.createdByActorId,
    updatedByActorId: row.updatedByActorId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toScanRecord(row: {
  id: string;
  projectId: string;
  kind: string;
  title: string;
  commit: string | null;
  prNumber: number | null;
  scope: string;
  summary: string;
  stats: Prisma.JsonValue;
  actorId: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  createdAt: Date;
}): ScanRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind,
    title: row.title,
    commit: row.commit,
    prNumber: row.prNumber,
    scope: row.scope,
    summary: row.summary,
    stats: NullableJsonObjectSchema.parse(row.stats),
    actorId: row.actorId,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    createdAt: row.createdAt,
  };
}

export function toLearningRecord(row: {
  id: string;
  projectId: string;
  submoduleId: string | null;
  title: string;
  body: string;
  tags: string[];
  actorId: string | null;
  createdAt: Date;
  updatedAt: Date;
}): LearningRecord {
  return {
    id: row.id,
    projectId: row.projectId,
    submoduleId: row.submoduleId,
    title: row.title,
    body: row.body,
    tags: [...row.tags],
    actorId: row.actorId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
