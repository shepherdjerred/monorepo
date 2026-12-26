import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import {
  managedFlagWriteIssues,
  type FlagValueKeyIssue,
} from "@shepherdjerred/feature-flags/flag-write-validation.ts";
import { FlagValueSchema } from "./schema.ts";

export const HISTORY_PAGE_LIMIT = 100;

export type FlagStoreOptions = {
  /** Clock for audit rows and `audit_started_at`. */
  readonly now?: () => Date;
};

export type DeploymentDocument = {
  readonly id: string;
  readonly revision: number;
  readonly flags: readonly FlagValue[];
};

export type DeploymentSummary = {
  readonly id: string;
  readonly revision: number;
  readonly flagCount: number;
};

export type ApplyFailure =
  | { readonly kind: "conflict"; readonly document: DeploymentDocument }
  | { readonly kind: "unknown-deployment" }
  | { readonly kind: "duplicate-key"; readonly key: string }
  | {
      readonly kind: "invalid-values";
      readonly issues: readonly FlagValueKeyIssue[];
    };

export type RetireFailure =
  | { readonly kind: "conflict"; readonly document: DeploymentDocument }
  | { readonly kind: "missing"; readonly keys: readonly string[] }
  | { readonly kind: "unknown-deployment" }
  | { readonly kind: "duplicate-key"; readonly key: string };

export type CachedDeployment = {
  readonly document: DeploymentDocument;
  readonly byKey: ReadonlyMap<string, FlagValue>;
};

/** What a recovery did, for the metrics. */
export type ReadRecoveryEvent =
  /** Dead idle connections were closed. */
  | { readonly kind: "reset" }
  /**
   * A read ran a second time. `answered`: the second run answered. `slow`: the
   * first one did after all, so its connection was alive. `failed`: neither.
   */
  | {
      readonly kind: "retry";
      readonly outcome: "answered" | "slow" | "failed";
    };

export type ReadRecovery = {
  /**
   * Runs a whole consumer read, and once more when its connection turned out
   * dead, so `read` must not write or count anything.
   */
  readonly run: <T>(read: () => Promise<T>) => Promise<T>;
  /** Calls `observer` for what `run` does from now on. */
  readonly observe: (observer: (event: ReadRecoveryEvent) => void) => void;
};

/** For a store whose connections cannot die, or are not its own. */
export const NO_READ_RECOVERY: ReadRecovery = {
  run: (read) => read(),
  observe: () => {
    // Nothing is ever recovered.
  },
};

export function duplicateKey(
  flags: readonly { readonly key: string }[],
): string | undefined {
  const seen = new Set<string>();
  for (const flag of flags) {
    if (seen.has(flag.key)) return flag.key;
    seen.add(flag.key);
  }
  return undefined;
}

/**
 * The first reason a write batch is refused before touching the database:
 * a repeated key, or any flag the managed inventory and value schemas reject.
 */
export function batchFailure(
  flags: readonly FlagValue[],
): ApplyFailure | undefined {
  const duplicate = duplicateKey(flags);
  if (duplicate !== undefined) return { kind: "duplicate-key", key: duplicate };
  const issues = managedFlagWriteIssues(flags);
  return issues.length === 0 ? undefined : { kind: "invalid-values", issues };
}

export function revisionFailure(
  result:
    | { readonly kind: "unknown" }
    | { readonly kind: "conflict"; readonly document: DeploymentDocument },
): {
  readonly ok: false;
  readonly failure: Extract<
    ApplyFailure,
    { kind: "conflict" | "unknown-deployment" }
  >;
} {
  return result.kind === "unknown"
    ? { ok: false, failure: { kind: "unknown-deployment" } }
    : { ok: false, failure: { kind: "conflict", document: result.document } };
}

export function parseFlag(body: string, key: string): FlagValue {
  const parsed = FlagValueSchema.safeParse(JSON.parse(body));
  if (!parsed.success) {
    throw new Error(`stored flag ${key} is not a flag value`);
  }
  return parsed.data;
}

export function parseAuditBody(body: string | null): unknown {
  return body === null ? null : JSON.parse(body);
}

export function validateHistoryLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > HISTORY_PAGE_LIMIT) {
    throw new Error(`history limit ${String(limit)} is out of range`);
  }
}

export function toCachedDeployment(
  id: string,
  revision: number,
  flags: readonly FlagValue[],
): CachedDeployment {
  return {
    document: { id, revision, flags },
    byKey: new Map(flags.map((flag) => [flag.key, flag])),
  };
}

export function finishCreateMissing(
  result:
    | { readonly kind: "unknown" }
    | { readonly kind: "unchanged"; readonly revision: number }
    | {
        readonly kind: "created";
        readonly revision: number;
        readonly created: readonly string[];
      },
  invalidateCache: () => void,
):
  | {
      readonly ok: true;
      readonly revision: number;
      readonly created: readonly string[];
    }
  | { readonly ok: false; readonly failure: ApplyFailure } {
  if (result.kind === "unknown") {
    return { ok: false, failure: { kind: "unknown-deployment" } };
  }
  if (result.kind === "unchanged") {
    return { ok: true, revision: result.revision, created: [] };
  }
  invalidateCache();
  return { ok: true, revision: result.revision, created: result.created };
}

export function finishRetire(
  result:
    | { readonly kind: "unknown" }
    | { readonly kind: "conflict"; readonly document: DeploymentDocument }
    | { readonly kind: "missing"; readonly keys: readonly string[] }
    | { readonly kind: "retired"; readonly revision: number },
  invalidateCache: () => void,
):
  | { readonly ok: true; readonly revision: number }
  | { readonly ok: false; readonly failure: RetireFailure } {
  if (result.kind === "missing") {
    return { ok: false, failure: { kind: "missing", keys: result.keys } };
  }
  if (result.kind === "retired") {
    invalidateCache();
    return { ok: true, revision: result.revision };
  }
  return revisionFailure(result);
}

export function findMissingKeys(
  flags: readonly FlagValue[],
  keys: readonly string[],
): {
  readonly present: ReadonlyMap<string, FlagValue>;
  readonly missing: readonly string[];
} {
  const present = new Map(flags.map((flag) => [flag.key, flag]));
  const missing = keys.filter((key) => !present.has(key));
  return { present, missing };
}
