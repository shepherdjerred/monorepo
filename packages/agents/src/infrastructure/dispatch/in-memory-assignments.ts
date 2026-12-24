import type { EnqueueDispatchInput } from "@shepherdjerred/agent-identity/dispatch-contract";
import {
  createQueuedAssignment,
  isActiveAssignmentStatus,
  type AssignmentUpdatePatch,
  type EnqueueStoredResult,
  type StoredAssignment,
} from "#domain/dispatch/ports.ts";
import {
  pickScalarAssignmentPatch,
  type AssignmentsStore,
} from "#infrastructure/dispatch/assignments-store.ts";

function cloneAssignment(record: StoredAssignment): StoredAssignment {
  return {
    ...record,
    resourceLocks: [...record.resourceLocks],
    issueLabels: [...record.issueLabels],
  };
}

function applyPatch(
  existing: StoredAssignment,
  patch: AssignmentUpdatePatch,
  now: Date,
): StoredAssignment {
  return {
    ...existing,
    ...pickScalarAssignmentPatch(patch),
    ...(patch.dispatchedAt === undefined
      ? {}
      : { dispatchedAt: patch.dispatchedAt?.toISOString() ?? null }),
    ...(patch.completedAt === undefined
      ? {}
      : { completedAt: patch.completedAt?.toISOString() ?? null }),
    updatedAt: now.toISOString(),
  };
}

export class InMemoryAssignmentsStore implements AssignmentsStore {
  readonly #records = new Map<string, StoredAssignment>();

  #findActiveForIssue(issueIdentifier: string): StoredAssignment | null {
    for (const record of this.#records.values()) {
      if (
        record.issueIdentifier === issueIdentifier &&
        isActiveAssignmentStatus(record.status)
      ) {
        return record;
      }
    }
    return null;
  }

  enqueue(
    input: EnqueueDispatchInput,
    runtimeKind: string,
    now: Date,
  ): Promise<EnqueueStoredResult> {
    const existing = this.#findActiveForIssue(input.issueIdentifier);
    if (existing !== null) {
      if (input.restartPrReady !== true || existing.status !== "pr_ready") {
        return Promise.resolve({
          assignment: cloneAssignment(existing),
          created: false,
        });
      }
      this.#records.set(
        existing.id,
        applyPatch(existing, { status: "completed", completedAt: now }, now),
      );
    }
    const created = createQueuedAssignment(input, runtimeKind, now);
    this.#records.set(created.id, created);
    return Promise.resolve({
      assignment: cloneAssignment(created),
      created: true,
    });
  }

  getById(id: string): Promise<StoredAssignment | null> {
    const found = this.#records.get(id);
    return Promise.resolve(found === undefined ? null : cloneAssignment(found));
  }

  getActiveByIssue(issueIdentifier: string): Promise<StoredAssignment | null> {
    const found = this.#findActiveForIssue(issueIdentifier);
    return Promise.resolve(found === null ? null : cloneAssignment(found));
  }

  listByIssue(issueIdentifier: string): Promise<StoredAssignment[]> {
    return Promise.resolve(
      [...this.#records.values()]
        .filter((record) => record.issueIdentifier === issueIdentifier)
        .toSorted((left, right) =>
          right.createdAt.localeCompare(left.createdAt),
        )
        .map((record) => cloneAssignment(record)),
    );
  }

  getActiveByIssues(
    issueIdentifiers: readonly string[],
  ): Promise<Record<string, StoredAssignment>> {
    const wanted = new Set(issueIdentifiers);
    const out: Record<string, StoredAssignment> = {};
    for (const record of this.#records.values()) {
      if (
        wanted.has(record.issueIdentifier) &&
        isActiveAssignmentStatus(record.status)
      ) {
        out[record.issueIdentifier] = cloneAssignment(record);
      }
    }
    return Promise.resolve(out);
  }

  listActive(): Promise<StoredAssignment[]> {
    return Promise.resolve(
      [...this.#records.values()]
        .filter((record) => isActiveAssignmentStatus(record.status))
        .toSorted((left, right) =>
          left.createdAt.localeCompare(right.createdAt),
        )
        .map((record) => cloneAssignment(record)),
    );
  }

  listRecent(limit: number): Promise<StoredAssignment[]> {
    return Promise.resolve(
      [...this.#records.values()]
        .toSorted((left, right) =>
          right.createdAt.localeCompare(left.createdAt),
        )
        .slice(0, limit)
        .map((record) => cloneAssignment(record)),
    );
  }

  update(
    id: string,
    patch: AssignmentUpdatePatch,
    now: Date,
  ): Promise<StoredAssignment | null> {
    const existing = this.#records.get(id);
    if (
      existing === undefined ||
      (patch.expectedStatus !== undefined &&
        existing.status !== patch.expectedStatus)
    ) {
      return Promise.resolve(null);
    }
    const updated = applyPatch(existing, patch, now);
    this.#records.set(id, updated);
    return Promise.resolve(cloneAssignment(updated));
  }

  cancel(
    id: string,
    reason: string,
    now: Date,
  ): Promise<StoredAssignment | null> {
    const existing = this.#records.get(id);
    if (existing === undefined || !isActiveAssignmentStatus(existing.status)) {
      return Promise.resolve(null);
    }
    const updated = applyPatch(
      existing,
      { status: "cancelled", lastError: reason, completedAt: now },
      now,
    );
    this.#records.set(id, updated);
    return Promise.resolve(cloneAssignment(updated));
  }
}
