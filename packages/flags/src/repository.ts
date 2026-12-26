import type { FlagDeployment } from "@shepherdjerred/feature-flags/deployments.ts";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import type { FlagsEvaluateRead } from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import type { unreadFlagDocuments } from "@shepherdjerred/feature-flags/unread-documents.ts";
import type { FlagAuditEntry, FlagsActor } from "./audit.ts";
import {
  NO_READ_RECOVERY,
  type ApplyFailure,
  type DeploymentDocument,
  type DeploymentSummary,
  type RetireFailure,
  type ReadRecovery,
} from "./store-shared.ts";
import { FlagStore } from "./store.ts";

export type FlagsAuditRepository = {
  readonly startedAt: () => Promise<Date>;
  readonly history: (
    deploymentId: string,
    key: string,
    page: { readonly before?: number | undefined; readonly limit: number },
  ) => Promise<{
    readonly entries: readonly FlagAuditEntry[];
    readonly nextBefore: number | null;
  }>;
  readonly createdAt: (
    deploymentId: string,
    key: string,
  ) => Promise<Date | undefined>;
  readonly lastChange: (
    deploymentId: string,
    key: string,
  ) => Promise<FlagAuditEntry | undefined>;
  readonly archive: () => Promise<FlagAuditEntry[]>;
};

/**
 * The async store contract shared by the PostgreSQL store and the SQLite
 * store adapter. Every server route, tRPC procedure, metric collector, and
 * audit view talks to this interface.
 */
export type FlagsRepository = {
  readonly audit: FlagsAuditRepository;
  readonly missingDeployments: (
    deployments?: readonly FlagDeployment[],
  ) => Promise<FlagDeployment[]>;
  readonly close: () => Promise<void>;
  /** Wraps the reads that consumers wait for. */
  readonly recovery: ReadRecovery;
  readonly seedFromInventory: (actor: FlagsActor) => Promise<{
    readonly seeded: readonly string[];
  }>;
  readonly seedDocuments: (
    documents: readonly { id: string; flags: readonly FlagValue[] }[],
    actor: FlagsActor,
  ) => Promise<{ readonly seeded: readonly string[] }>;
  readonly unreadDocuments: () => ReturnType<typeof unreadFlagDocuments>;
  readonly list: () => Promise<DeploymentSummary[]>;
  readonly revision: (id: string) => Promise<number | undefined>;
  readonly document: (id: string) => Promise<DeploymentDocument | undefined>;
  readonly flag: (
    id: string,
    key: string,
  ) => Promise<
    { readonly revision: number; readonly flag: FlagValue } | undefined
  >;
  readonly apply: (
    id: string,
    expectedRevision: number,
    flags: readonly FlagValue[],
    actor: FlagsActor,
  ) => Promise<
    | { readonly ok: true; readonly revision: number }
    | { readonly ok: false; readonly failure: ApplyFailure }
  >;
  readonly createMissing: (
    id: string,
    flags: readonly FlagValue[],
    actor: FlagsActor,
  ) => Promise<
    | {
        readonly ok: true;
        readonly revision: number;
        readonly created: readonly string[];
      }
    | { readonly ok: false; readonly failure: ApplyFailure }
  >;
  readonly retire: (
    id: string,
    expectedRevision: number,
    keys: readonly string[],
    actor: FlagsActor,
  ) => Promise<
    | { readonly ok: true; readonly revision: number }
    | { readonly ok: false; readonly failure: RetireFailure }
  >;
  readonly evaluate: (
    id: string,
    key: string,
    context: Readonly<Record<string, string>>,
  ) => Promise<FlagsEvaluateRead>;
};

export type FlagsStoreInput = FlagsRepository | FlagStore;

/** Adapts the synchronous SQLite `FlagStore` to the async `FlagsRepository`. */
export function asyncFlagsRepository(store: FlagStore): FlagsRepository {
  return {
    recovery: NO_READ_RECOVERY,
    audit: {
      startedAt: () => Promise.resolve(store.audit.startedAt()),
      history: (deploymentId, key, page) =>
        Promise.resolve(store.audit.history(deploymentId, key, page)),
      createdAt: (deploymentId, key) =>
        Promise.resolve(store.audit.createdAt(deploymentId, key)),
      lastChange: (deploymentId, key) =>
        Promise.resolve(store.audit.lastChange(deploymentId, key)),
      archive: () => Promise.resolve(store.audit.archive()),
    },
    missingDeployments: (deployments) =>
      Promise.resolve(store.missingDeployments(deployments)),
    close: () => {
      store.close();
      return Promise.resolve();
    },
    seedFromInventory: (actor) =>
      Promise.resolve(store.seedFromInventory(actor)),
    seedDocuments: (documents, actor) =>
      Promise.resolve(store.seedDocuments(documents, actor)),
    unreadDocuments: () => store.unreadDocuments(),
    list: () => Promise.resolve(store.list()),
    revision: (id) => Promise.resolve(store.revision(id)),
    document: (id) => Promise.resolve(store.document(id)),
    flag: (id, key) => Promise.resolve(store.flag(id, key)),
    apply: (id, expectedRevision, flags, actor) =>
      Promise.resolve(store.apply(id, expectedRevision, flags, actor)),
    createMissing: (id, flags, actor) =>
      Promise.resolve(store.createMissing(id, flags, actor)),
    retire: (id, expectedRevision, keys, actor) =>
      Promise.resolve(store.retire(id, expectedRevision, keys, actor)),
    evaluate: (id, key, context) =>
      Promise.resolve(store.evaluate(id, key, context)),
  };
}

/** Accepts either an async `FlagsRepository` or a synchronous SQLite `FlagStore`. */
export function toFlagsRepository(store: FlagsStoreInput): FlagsRepository {
  return store instanceof FlagStore ? asyncFlagsRepository(store) : store;
}
