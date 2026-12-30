import type { KeyObject } from "node:crypto";
import type { Pipeline } from "#src/schemas.ts";
import type { ReportError } from "#src/errors.ts";
import type { ImageFetcher } from "#src/images.ts";
import type { CompareChangedFiles } from "#src/github-compare.ts";
import type { StackSelection } from "#src/github-stack.ts";
import type { MergeTrainSelection } from "#src/merge-train.ts";
import type {
  SuccessfulWorkflowPipeline,
  shareBrowserProof,
} from "#src/woodpecker-api.ts";
import type { PerformanceOptions } from "#src/performance-config.ts";

export type AppOptions = {
  readonly reportError?: ReportError | undefined;
  readonly deliveryPublicationEnabled?: (branch: string) => Promise<boolean>;
  readonly maintenanceEnabled?: (manual: boolean) => Promise<boolean>;
  /** Admits the owner's manual `CI_EXTENDED_REQUEST` pipeline; off by default. */
  readonly extendedVerifyEnabled?: () => Promise<boolean>;
  /** Skips heavy per-PR verification for trusted ready PRs when Merge-Train-First is enabled. */
  readonly mergeTrainFirstEnabled?: () => Promise<boolean>;
  /** Enables affected Playwright browser partitions on merge-train/* (EXP-214). */
  readonly mergeTrainBrowserGateEnabled?: () => Promise<boolean>;
  /** Enables affected non-push Docker/AOT image smoke builds on merge-train/* (EXP-214). */
  readonly mergeTrainImageSmokeEnabled?: () => Promise<boolean>;
  readonly sourceCacheEnabled?: (branch: string) => Promise<boolean>;
  readonly performanceOptions?: (branch: string) => Promise<PerformanceOptions>;
  readonly trustedGateImage?: string;
  /** Resolves Woodpecker's signing key; the caller caches it. */
  readonly publicKey: () => Promise<KeyObject>;
  /** Reads a committed file at a given commit. */
  readonly imageFetcher: ImageFetcher;
  /** Resolves the newest green commit on a branch. */
  readonly changedBase: (
    repoId: number,
    branch: string,
  ) => Promise<string | undefined>;
  readonly verifyBase: (
    repoId: number,
    branch: string,
  ) => Promise<string | undefined>;
  readonly browserBase?: ReturnType<typeof shareBrowserProof>;
  /**
   * Resolves the newest pipeline with successful image and pin handoffs. Its
   * commit scopes builds; its number addresses pins not yet merged into main.
   */
  readonly imageReleaseBase: (
    repoId: number,
    branch: string,
  ) => Promise<SuccessfulWorkflowPipeline | undefined>;
  /** Lists the files changed since a commit, or undefined when it cannot tell. */
  readonly compareChangedFiles: CompareChangedFiles;
  readonly stackSelection?: (
    pipeline: Pipeline,
  ) => Promise<StackSelection | undefined>;
  /** Verifies a merge-train push commit and its open member PRs. */
  readonly mergeTrainSelection?: (
    pipeline: Pipeline,
  ) => Promise<MergeTrainSelection | undefined>;
  /** Checks an exact automation proposal head against forge review state. */
  readonly automationHeadApproved?: (pipeline: Pipeline) => Promise<boolean>;
  /** Best-effort capacity cleanup; never substitutes for current-head gates. */
  readonly cancelSupersededPr?: (
    repoId: number,
    pipeline: Pipeline,
  ) => Promise<unknown>;
  /** Best-effort cleanup of orphaned/older active runs for the same Merge Train ID. */
  readonly cancelSupersededTrain?: (
    repoId: number,
    pipeline: Pipeline,
  ) => Promise<unknown>;
  /** Gates pre-publication push main supersession (`AI-823`). */
  readonly supersedeMainEnabled?: () => Promise<boolean>;
  /** Returns a newer default-branch tip SHA when a push main commit is already superseded. */
  readonly mainSupersededBy?: (
    pipeline: Pipeline,
    defaultBranch: string,
  ) => Promise<string | null>;
  /** Best-effort pre-publication push main coalescing (`AI-823`). */
  readonly cancelSupersededMain?: (
    repoId: number,
    pipeline: Pipeline,
    defaultBranch: string,
  ) => Promise<unknown>;
};
