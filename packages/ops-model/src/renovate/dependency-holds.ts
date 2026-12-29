import { z } from "zod";
import rawHolds from "./dependency-holds.json" with { type: "json" };

const IsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const TrackerIssueSchema = z.string().regex(/^(?:AI|SJ)-\d+$/u);

const DependencyHoldSchema = z.object({
  packageName: z.string().min(1),
  aliases: z.array(z.string().min(1)).default([]),
  heldAt: z.string().min(1),
  blockedTarget: z.string().min(1).optional(),
  reason: z.string().min(1),
  reevaluateWhen: z.string().min(1),
  trackerIssue: TrackerIssueSchema.optional(),
  inapplicableAdvisories: z.array(z.string().min(1)).default([]),
  owner: z.string().min(1),
  lastReviewedAt: IsoDateSchema,
});
export type DependencyHold = z.infer<typeof DependencyHoldSchema>;

const DependencyHoldsDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  holds: z.array(DependencyHoldSchema),
});

export const DEPENDENCY_HOLDS: readonly DependencyHold[] =
  DependencyHoldsDocumentSchema.parse(rawHolds).holds;

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

export function findDependencyHold(
  packageName: string,
  holds: readonly DependencyHold[] = DEPENDENCY_HOLDS,
): DependencyHold | undefined {
  const target = normalizeKey(packageName);
  return holds.find(
    (hold) =>
      normalizeKey(hold.packageName) === target ||
      hold.aliases.some((alias) => normalizeKey(alias) === target),
  );
}

export function isInapplicableAdvisory(
  packageName: string,
  advisoryId: string,
  holds: readonly DependencyHold[] = DEPENDENCY_HOLDS,
): boolean {
  const hold = findDependencyHold(packageName, holds);
  if (hold === undefined) return false;
  const normalized = normalizeKey(advisoryId);
  return hold.inapplicableAdvisories.some(
    (id) => normalizeKey(id) === normalized,
  );
}
