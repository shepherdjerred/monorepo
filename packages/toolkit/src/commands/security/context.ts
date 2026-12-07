import type { SecurityRuntime } from "#lib/security/runtime.ts";
import type { GitDiffRunner } from "#lib/security/stale.ts";

export type SecurityCommandContext = SecurityRuntime & {
  readonly readStdin: () => Promise<string>;
  readonly gitDiff: GitDiffRunner;
  readonly resolveRepoRoot: (explicitDir?: string) => Promise<string>;
};
