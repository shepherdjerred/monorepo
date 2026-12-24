import { z } from "zod/v4";
import type { RetentionTotal } from "@shepherdjerred/delivery/artifact-retention-contract";

export const ArtifactRetentionInputSchema = z
  .object({
    /** Reports whatever the mode flag says. */
    dryRun: z.boolean().default(false),
  })
  .strict();
export type ArtifactRetentionInput = z.input<
  typeof ArtifactRetentionInputSchema
>;

export type ArtifactRetentionMode = "report" | "delete";

export type ArtifactRetentionPolicyView = {
  /** `delete` only when the flag says so and the Flags snapshot was fresh. */
  mode: ArtifactRetentionMode;
  maxDeletes: number;
  maxDeleteBytes: number;
  provenance: { mode: string; maxDeletes: string; maxDeleteBytes: string };
};

/** One listed object. The last three fields must still match at deletion. */
export type ListedArchive = {
  key: string;
  size: number;
  lastModified: string;
  etag: string;
};

export type ObjectCount = { objects: number; bytes: number };

export type ArtifactRetentionPlan = {
  policy: ArtifactRetentionPolicyView;
  mode: ArtifactRetentionMode;
  evaluatedAt: string;
  minimumAgeDays: number;
  rollbackWindowDays: number | null;
  /** Why nothing is deletable; empty when Delivery trusted the listing. */
  blocked: string[];
  totals: RetentionTotal[];
  /** Everything deletable, before the caps. */
  candidates: ObjectCount;
  /** The oldest candidates that fit both caps: this run's whole budget. */
  selected: ListedArchive[];
};

export type DeleteBatchResult = ObjectCount & {
  /** Set when the run must delete nothing more. */
  stopped?: { reason: string; failed: boolean };
};

export type ArtifactRetentionReport = Omit<
  ArtifactRetentionPlan,
  "selected"
> & {
  dryRun: boolean;
  startedAt: string;
  /** What this run could delete at most, after the caps. */
  selected: ObjectCount;
  deleted: ObjectCount;
  /** Why deleting ended before the selection did. */
  stopReason?: string;
  /** Set when a person must look: the run then fails after publishing. */
  failure?: string;
};
