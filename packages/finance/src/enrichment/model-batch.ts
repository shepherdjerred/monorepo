/**
 * Rations model calls across a long queue. One request asks about a limited
 * number of transactions, and a transaction the model already answered is not
 * asked about again until something it was told changes.
 */

import {
  type LlmCategorizerInput,
  type LlmCategorizerPort,
  NOTE_PREFIX,
} from "./types.ts";

export type ModelBatch = {
  readonly port: LlmCategorizerPort;
  /** Rows left for the next batch. */
  readonly deferred: ReadonlySet<string>;
  /** Rows not worth asking about now: answered already, or just failed. */
  readonly settled: ReadonlySet<string>;
  /** Rows asked about in this batch without an answer. */
  readonly unanswered: ReadonlySet<string>;
  /** What each answered row was asked, to recognise the question next time. */
  readonly fingerprints: ReadonlyMap<string, string>;
};

/**
 * Leaves out the merchant and category when there is a bank description,
 * because an answer changes both.
 */
function fingerprint(input: LlmCategorizerInput): string {
  const { transaction: tx } = input;
  const note = tx.notes ?? "";
  const question = JSON.stringify([
    tx.originalStatement ?? tx.merchant,
    String(tx.amountCents),
    tx.accountName,
    note.startsWith(NOTE_PREFIX) ? "" : note,
    input.vendorNote ?? "",
    (input.receiptItems ?? []).map((item) => item.title),
    input.hintsText ?? "",
    input.candidateCategories.map((category) => category.name),
  ]);
  return new Bun.CryptoHasher("sha256")
    .update(question)
    .digest("hex")
    .slice(0, 16);
}

export function createModelBatch(options: {
  readonly port: LlmCategorizerPort;
  readonly maxTransactions: number;
  readonly answered: ReadonlyMap<string, string>;
  /** Rows whose last attempt failed not long ago. */
  readonly resting: ReadonlySet<string>;
}): ModelBatch {
  const deferred = new Set<string>();
  const settled = new Set<string>();
  const unanswered = new Set<string>();
  const fingerprints = new Map<string, string>();
  let asked = 0;

  return {
    port: {
      async categorize(input) {
        const { id } = input.transaction;
        const question = fingerprint(input);
        if (options.resting.has(id) || options.answered.get(id) === question) {
          settled.add(id);
          return null;
        }
        if (asked >= options.maxTransactions) {
          deferred.add(id);
          return null;
        }
        asked += 1;
        const answer = await options.port.categorize(input);
        if (answer === null) {
          unanswered.add(id);
        } else {
          fingerprints.set(id, question);
        }
        return answer;
      },
    },
    deferred,
    settled,
    unanswered,
    fingerprints,
  };
}
