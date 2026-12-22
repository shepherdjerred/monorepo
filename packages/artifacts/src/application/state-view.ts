import type { Prisma } from "#generated/prisma/client.ts";
import type { ArtifactStateView } from "#shared/procedures.ts";
import {
  StateObjectSchema,
  type StateJsonValue,
  type StateObject,
} from "#shared/state.ts";

export const STATE_INCLUDE = {
  updatedBy: { select: { key: true, kind: true, name: true } },
} as const;

export type StateRow = Prisma.ArtifactStateGetPayload<{
  include: typeof STATE_INCLUDE;
}>;

function toJsonValue(value: StateJsonValue): Prisma.InputJsonValue | null {
  if (value === null) return null;
  if (typeof value === "object") {
    return Array.isArray(value)
      ? value.map((item) => toJsonValue(item))
      : toJsonObject(value);
  }
  return value;
}

export function toJsonObject(
  value: Readonly<StateObject>,
): Prisma.InputJsonObject {
  const entries: [string, Prisma.InputJsonValue | null][] = [];
  for (const [key, entry] of Object.entries(value)) {
    entries.push([key, toJsonValue(entry)]);
  }
  return Object.fromEntries(entries);
}

export function presentState(row: StateRow): ArtifactStateView {
  return {
    artifactId: row.artifactId,
    data: StateObjectSchema.parse(row.data),
    revision: row.revision,
    versionId: row.versionId,
    updatedBy: {
      key: row.updatedBy.key,
      kind: row.updatedBy.kind,
      name: row.updatedBy.name,
    },
    updatedAt: row.updatedAt.toISOString(),
    submittedAt: row.submittedAt?.toISOString() ?? null,
    submittedRev: row.submittedRev,
    submissionThreadId: row.submissionThreadId,
  };
}
