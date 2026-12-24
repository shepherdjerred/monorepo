import {
  RETENTION_MINIMUM_AGE_DAYS,
  ROLLBACK_WINDOW_DEFAULT_DAYS,
  type ArtifactRetentionDecision,
  type EvaluateArtifactRetention,
} from "@shepherdjerred/delivery/artifact-retention-contract";
import type {
  ArtifactRetentionPolicyView,
  ListedArchive,
} from "#shared/delivery-artifact-retention/types.ts";
import type { RetentionDependencies, RetentionStore } from "./core.ts";

export const archiveKey = (n: number) =>
  `sites/wiki/${n.toString(16).padStart(64, "0")}.tar`;

export function retentionPolicy(
  overrides: Partial<ArtifactRetentionPolicyView> = {},
): ArtifactRetentionPolicyView {
  return {
    mode: "delete",
    maxDeletes: 500,
    maxDeleteBytes: 50_000_000_000,
    provenance: { mode: "flag", maxDeletes: "flag", maxDeleteBytes: "flag" },
    ...overrides,
  };
}

/**
 * An in-memory bucket beside a stand-in for Delivery's decision. Objects are
 * deletable unless named in `retained`; Delivery's own tests prove its rules.
 */
export class FakeRetention implements RetentionStore {
  readonly objects = new Map<string, ListedArchive>();
  readonly retained = new Set<string>();
  readonly deleteCalls: string[] = [];
  readonly requests: EvaluateArtifactRetention[] = [];
  policy = retentionPolicy();
  blocked: string[] = [];
  pageSize = 1000;
  /** Runs before each re-check, to change the world after the listing. */
  beforeRecheck: (() => void) | undefined;
  refuseDelete = new Set<string>();
  /** Runs between the last object read and each delete. */
  beforeDelete: ((key: string) => void) | undefined;

  constructor(count: number, size = 10) {
    for (let n = 1; n <= count; n += 1)
      this.objects.set(archiveKey(n), {
        key: archiveKey(n),
        size,
        lastModified: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
        etag: `"etag-${String(n)}"`,
      });
  }

  update(n: number, change: Partial<ListedArchive>): void {
    this.objects.set(archiveKey(n), {
      ...this.required(archiveKey(n)),
      ...change,
    });
  }

  private required(key: string): ListedArchive {
    const object = this.objects.get(key);
    if (object === undefined) throw new Error(`NotFound ${key}`);
    return object;
  }

  list(token: string | undefined) {
    const all = [...this.objects.values()];
    const start = Number(token ?? 0);
    const end = start + this.pageSize;
    return Promise.resolve({
      objects: all.slice(start, end),
      nextToken: end < all.length ? String(end) : undefined,
    });
  }

  head(key: string) {
    return Promise.try(() => this.required(key));
  }

  delete({ key, etag }: ListedArchive) {
    return Promise.try(() => {
      this.beforeDelete?.(key);
      this.deleteCalls.push(key);
      if (this.refuseDelete.has(key)) throw new Error("AccessDenied");
      if (this.objects.get(key)?.etag !== etag) return "changed" as const;
      this.objects.delete(key);
      return "deleted" as const;
    });
  }

  evaluate(
    request: EvaluateArtifactRetention,
  ): Promise<ArtifactRetentionDecision> {
    this.requests.push(request);
    if (request.scope === "recheck") this.beforeRecheck?.();
    const free = request.objects.filter(({ key }) => !this.retained.has(key));
    const kept = request.objects.length - free.length;
    return Promise.resolve({
      evaluatedAt: new Date(0).toISOString(),
      minimumAgeDays: RETENTION_MINIMUM_AGE_DAYS,
      rollbackWindowDays: ROLLBACK_WINDOW_DEFAULT_DAYS,
      blocked: this.blocked,
      candidates: this.blocked.length > 0 ? [] : free,
      totals: [
        {
          prefix: "sites/wiki",
          verdict: "candidate-unreferenced",
          objects: free.length,
          bytes: free.reduce((total, { size }) => total + size, 0),
        },
        {
          prefix: "sites/wiki",
          verdict: "accepted",
          objects: kept,
          bytes: kept * 10,
        },
      ],
    });
  }

  dependencies(
    overrides: Partial<RetentionDependencies> = {},
  ): RetentionDependencies {
    return {
      store: this,
      evaluate: (request) => this.evaluate(request),
      policy: () => Promise.resolve(this.policy),
      ...overrides,
    };
  }
}
