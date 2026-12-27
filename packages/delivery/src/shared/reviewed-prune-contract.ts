import { z } from "zod";

const NonEmpty = z.string().min(1);

const PROTECTED_PRUNE_KINDS = new Set([
  "Application",
  "Namespace",
  "PersistentVolume",
  "PersistentVolumeClaim",
]);

/** One reviewed obsolete Kubernetes resource to prune after a full sync. */
export const ReviewedPruneTargetSchema = z.strictObject({
  group: z.string(),
  kind: NonEmpty,
  namespace: NonEmpty,
  name: NonEmpty,
  uid: NonEmpty,
});
export type ReviewedPruneTarget = z.infer<typeof ReviewedPruneTargetSchema>;

function isAllowedPruneTarget(target: ReviewedPruneTarget): boolean {
  if (PROTECTED_PRUNE_KINDS.has(target.kind)) return false;
  return !(target.group === "acid.zalan.do" && target.kind === "postgresql");
}

function targetKey(target: ReviewedPruneTarget): string {
  return `${target.group}/${target.kind} ${target.namespace}/${target.name}`;
}

export const ReviewedPruneListSchema = z
  .array(ReviewedPruneTargetSchema)
  .min(1)
  .max(1000)
  .refine(
    (items) =>
      items.length === new Set(items.map((item) => targetKey(item))).size,
    "a reviewed prune target is named twice",
  )
  .refine(
    (items) => items.every((item) => isAllowedPruneTarget(item)),
    "protected or stateful resources cannot be pruned by selection",
  );
