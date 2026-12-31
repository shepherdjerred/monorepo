import type {
  AuditContext,
  MutationAction,
  MutationEntityType,
} from "../auth-types.ts";
import type { StoredEntry, StoredUser } from "./in-memory-helpers.ts";
import type { InMemorySecondaryCtx } from "./in-memory-secondary.ts";
import type { InMemoryBackingState } from "./in-memory-tasks.ts";
import { recordInMemoryMutation } from "./in-memory-tokens-audit.ts";

export function ensureInMemoryUser(
  state: InMemoryBackingState,
  userId: string,
): StoredUser {
  let user = state.users.get(userId);
  if (user === undefined) {
    user = {
      id: userId,
      email: `${userId}@tasknotes.local`,
      name: "Default User",
      syncSequence: 0n,
    };
    state.users.set(userId, user);
  }
  return user;
}

export function nextInMemorySyncSeq(
  state: InMemoryBackingState,
  userId: string,
): bigint {
  const user = ensureInMemoryUser(state, userId);
  user.syncSequence += 1n;
  return user.syncSequence;
}

export function mutateInMemoryWithAudit<T extends object>(
  state: InMemoryBackingState,
  auditContext: AuditContext | undefined,
  params: {
    map: Map<string, StoredEntry<T>>;
    id: string;
    userId: string;
    entityType: MutationEntityType;
    resolveAction: (before: T, after: T) => MutationAction;
    mutate: (val: T, nowIso: string) => void;
  },
): T | null {
  const entry = params.map.get(params.id);
  if (entry?.userId !== params.userId) {
    return null;
  }
  const before = structuredClone(entry.value);
  const now = state.clock.now();
  params.mutate(entry.value, now.toISOString());
  const syncSeq = nextInMemorySyncSeq(state, params.userId);
  entry.updatedAt = now;
  entry.syncSeq = syncSeq;
  const after = structuredClone(entry.value);
  recordInMemoryMutation(state.mutationEvents, state.clock, {
    userId: params.userId,
    syncSeq,
    entityType: params.entityType,
    entityId: params.id,
    action: params.resolveAction(before, after),
    audit: auditContext,
    before,
    after,
    onCommit: (fn) => {
      state.metrics.enqueue(fn);
    },
  });
  return after;
}

export function deleteInMemoryTimestamped<
  T extends { is_deleted: boolean; updated_at: string },
>(
  state: InMemoryBackingState,
  auditContext: AuditContext | undefined,
  params: {
    map: Map<string, StoredEntry<T>>;
    id: string;
    userId: string;
    entityType: MutationEntityType;
  },
): boolean {
  const updated = mutateInMemoryWithAudit(state, auditContext, {
    ...params,
    resolveAction: () => "delete",
    mutate: (val, nowIso) => {
      val.is_deleted = true;
      val.updated_at = nowIso;
    },
  });
  return updated !== null;
}

export function buildInMemorySecondaryCtx(
  state: InMemoryBackingState,
  auditContext: AuditContext | undefined,
): InMemorySecondaryCtx {
  return {
    clock: state.clock,
    audit: auditContext,
    mutationEvents: state.mutationEvents,
    tasks: state.tasks,
    projects: state.projects,
    sections: state.sections,
    labels: state.labels,
    filters: state.filters,
    voiceNotes: state.voiceNotes,
    nextSyncSeq: (uid) => nextInMemorySyncSeq(state, uid),
    onCommit: (fn) => {
      state.metrics.enqueue(fn);
    },
    mutateWithAudit: (params) =>
      mutateInMemoryWithAudit(state, auditContext, params),
  };
}

export function toPromise<T>(fn: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(fn());
  });
}
