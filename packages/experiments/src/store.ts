import { createHash } from "node:crypto";
import type { z } from "zod";
import {
  ExperimentRetention,
  formatExperimentIdentifier,
  parseExperimentIdentifier,
  type CreateExperimentSchema,
  type Experiment,
  type ExperimentListQuery,
  type ExperimentSummary,
} from "./contract.ts";
import {
  applyExperimentCommand,
  createExperiment,
  ExperimentFailure,
  type ExperimentCommand,
  type ExperimentState,
  type ExperimentWriteContext,
  isDue,
  summaryOf,
} from "./domain.ts";

export type ExperimentWrite =
  | { kind: "create"; input: z.infer<typeof CreateExperimentSchema> }
  | { id: string; command: ExperimentCommand };

export type ExperimentStore = {
  list: (
    query: ExperimentListQuery,
    today: string,
  ) => Promise<ExperimentSummary[]>;
  find: (id: string, today: string) => Promise<Experiment | null>;
  countDue: (today: string) => Promise<number>;
  write: (
    write: ExperimentWrite,
    context: ExperimentWriteContext,
  ) => Promise<Experiment>;
  prune: (
    input: z.output<typeof ExperimentRetention.input>,
    now: Date,
  ) => Promise<z.infer<typeof ExperimentRetention.result>>;
  ping: () => Promise<boolean>;
  close: () => Promise<void>;
};

export type Receipt = { fingerprint: string };

export function requestIdOf(write: ExperimentWrite): string {
  return "id" in write ? write.command.input.requestId : write.input.requestId;
}

export function fingerprintOf(write: ExperimentWrite, actor: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ write, actor }))
    .digest("hex");
}

export function checkFingerprint(receipt: Receipt, fingerprint: string) {
  if (receipt.fingerprint !== fingerprint) {
    throw new ExperimentFailure(
      409,
      "request_id_conflict",
      "This request ID was already used for a different operation",
    );
  }
}

export function nextMutation(
  write: ExperimentWrite,
  state: ExperimentState | undefined,
  context: ExperimentWriteContext,
) {
  if (!("id" in write))
    return createExperiment(
      crypto.randomUUID(),
      write.input,
      context.actor,
      context.at,
    );
  if (state === undefined) {
    throw new ExperimentFailure(404, "not_found", "Experiment not found");
  }
  return applyExperimentCommand(state, write.command, context);
}

export function createMemoryExperimentStore(): ExperimentStore {
  let nextNumber = 1;
  const records = new Map<string, Experiment>();
  const byNumber = new Map<number, string>();
  const receipts = new Map<string, Receipt & { result: Experiment }>();

  function resolveId(ref: string): string | undefined {
    const parsed = parseExperimentIdentifier(ref);
    if (parsed !== null) {
      return byNumber.get(parsed);
    }
    return ref.toLowerCase();
  }

  function deleteBatch(batch: readonly Experiment[]): void {
    const deletedIds = new Set(batch.map((experiment) => experiment.id));
    for (const experiment of batch) {
      records.delete(experiment.id);
      const parsedNumber =
        experiment.identifier === undefined
          ? null
          : parseExperimentIdentifier(experiment.identifier);
      if (parsedNumber !== null) {
        byNumber.delete(parsedNumber);
      }
    }
    for (const [reqId, entry] of receipts.entries()) {
      if (deletedIds.has(entry.result.id)) {
        receipts.delete(reqId);
      }
    }
  }

  return {
    list(query, today) {
      const text = query.q?.toLowerCase() ?? "";
      const views = {
        drafts: "draft",
        running: "running",
        decided: "decided",
        discarded: "discarded",
      };
      const items = [...records.values()].filter((experiment) => {
        const matchesText =
          experiment.id === text ||
          experiment.identifier?.toLowerCase() === text ||
          [experiment.title, experiment.owner].some((value) =>
            value.toLowerCase().includes(text),
          );
        if (!matchesText) return false;
        return query.view === "due"
          ? isDue(experiment, today)
          : query.view === undefined ||
              query.view === "all" ||
              experiment.status === views[query.view];
      });
      items.sort((a, b) =>
        query.view === "due"
          ? (a.reviewDate ?? "").localeCompare(b.reviewDate ?? "") ||
            a.id.localeCompare(b.id)
          : b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
      );
      return Promise.resolve(
        items.map(
          ({ timeline: _timeline, isDue: _isDue, identifier, ...state }) => ({
            ...summaryOf(state, today),
            ...(identifier === undefined ? {} : { identifier }),
          }),
        ),
      );
    },
    find(id, today) {
      const resolvedId = resolveId(id);
      const record =
        resolvedId === undefined ? undefined : records.get(resolvedId);
      return Promise.resolve(
        record === undefined
          ? null
          : { ...record, isDue: isDue(record, today) },
      );
    },
    countDue(today) {
      return Promise.resolve(
        [...records.values()].filter((record) => isDue(record, today)).length,
      );
    },
    // A refused write rejects, as PostgreSQL's does, instead of throwing.
    write: (write, context) =>
      Promise.try(() => {
        const requestId = requestIdOf(write);
        const fingerprint = fingerprintOf(write, context.actor);
        const receipt = receipts.get(requestId);
        if (receipt !== undefined) {
          checkFingerprint(receipt, fingerprint);
          return receipt.result;
        }

        const resolvedId = "id" in write ? resolveId(write.id) : undefined;
        const previous =
          resolvedId === undefined ? undefined : records.get(resolvedId);
        const { state, event } = nextMutation(write, previous, context);
        let identifier = previous?.identifier;
        if (identifier === undefined) {
          const assigned = nextNumber;
          nextNumber += 1;
          identifier = formatExperimentIdentifier(assigned);
          byNumber.set(assigned, state.id);
        }
        const result: Experiment = {
          ...state,
          identifier,
          isDue: isDue(state, context.today),
          timeline: [...(previous?.timeline ?? []), event],
        };
        records.set(result.id, result);
        receipts.set(requestId, { fingerprint, result });
        return result;
      }),
    prune(input, now) {
      const cutoff = ExperimentRetention.cutoff(now, input.retentionDays);
      const excluded = ExperimentRetention.parseExcluded(input.excludeIds);
      const eligible = [...records.values()]
        .filter((e) =>
          ExperimentRetention.isEligible(
            {
              id: e.id,
              number:
                e.identifier === undefined
                  ? null
                  : parseExperimentIdentifier(e.identifier),
              status: e.status,
              updatedAt: e.updatedAt,
              timeline: e.timeline,
            },
            cutoff,
            excluded,
          ),
        )
        .toSorted(
          (a, b) =>
            Date.parse(a.updatedAt) - Date.parse(b.updatedAt) ||
            a.id.localeCompare(b.id),
        );
      const hasMore = eligible.length > input.batchSize;
      const batch = hasMore ? eligible.slice(0, input.batchSize) : eligible;
      if (!input.dryRun && batch.length > 0) deleteBatch(batch);
      return Promise.resolve({
        dryRun: input.dryRun,
        cutoff: cutoff.toISOString(),
        retentionDays: input.retentionDays,
        batchSize: input.batchSize,
        candidateCount: batch.length,
        deletedCount: input.dryRun ? 0 : batch.length,
        hasMore,
        sampleIds: batch
          .slice(0, ExperimentRetention.sampleLimit)
          .map((e) => e.id),
      });
    },
    ping: () => Promise.resolve(true),
    close: () => Promise.resolve(),
  };
}
