/**
 * Proof that the ExperimentStore contract has teeth: each deliberately wrong
 * twin below reproduces one divergence a database and a twin commonly drift
 * on, and the contract cases for that divergence must reject it.
 */
import { memoryStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import { experimentStoreContractCases } from "./experiment-store.contract.ts";
import {
  createMemoryExperimentStore,
  requestIdOf,
  type ExperimentStore,
  type ExperimentWrite,
} from "./store.ts";

type WrongTwin = {
  readonly divergence: string;
  readonly tag: string;
  readonly build: (store: ExperimentStore) => ExperimentStore;
};

function withRequestId(
  write: ExperimentWrite,
  requestId: ReturnType<typeof crypto.randomUUID>,
): ExperimentWrite {
  const copy = structuredClone(write);
  if ("id" in copy) copy.command.input.requestId = requestId;
  else copy.input.requestId = requestId;
  return copy;
}

const wrongTwins: readonly WrongTwin[] = [
  {
    divergence: "returns lists in the reverse of the documented order",
    tag: "[order]",
    build: (store) => ({
      ...store,
      list: async (query, today) => {
        const items = await store.list(query, today);
        return items.reverse();
      },
    }),
  },
  {
    divergence: "treats a replayed request ID as a new write",
    tag: "[unique]",
    build: (store) => ({
      ...store,
      write: (write, context) =>
        store.write(withRequestId(write, crypto.randomUUID()), context),
    }),
  },
  {
    divergence: "keeps the request ID of a write that failed partway",
    tag: "[txn]",
    build: (store) => {
      const failed = new Set<string>();
      return {
        ...store,
        async write(write, context) {
          const requestId = requestIdOf(write);
          if (failed.has(requestId)) throw new Error("request_id_conflict");
          try {
            return await store.write(write, context);
          } catch (error) {
            failed.add(requestId);
            throw error;
          }
        },
      };
    },
  },
  {
    divergence: "matches search text case-sensitively",
    tag: "[case]",
    build: (store) => ({
      ...store,
      list: async (query, today) => {
        const items = await store.list(query, today);
        const text = query.q ?? "";
        return items.filter(
          ({ id, title, owner }) =>
            id === text || title.includes(text) || owner.includes(text),
        );
      },
    }),
  },
  {
    divergence: "truncates timestamps to whole seconds",
    tag: "[time]",
    build: (store) => ({
      ...store,
      write: (write, context) =>
        store.write(write, {
          ...context,
          at: context.at.replace(/\.\d{3}Z$/u, ".000Z"),
        }),
    }),
  },
];

describe("ExperimentStore contract rejects wrong twins", () => {
  for (const twin of wrongTwins) {
    const cases = experimentStoreContractCases.filter(({ title }) =>
      title.startsWith(twin.tag),
    );

    it(`has ${twin.tag} cases`, () => {
      expect(cases.length).toBeGreaterThan(0);
    });

    it(`fails a twin that ${twin.divergence}`, async () => {
      const make = memoryStoreHarness(() =>
        twin.build(createMemoryExperimentStore()),
      );
      const outcomes = await Promise.all(
        cases.map(async ({ title, run }) => {
          const harness = await make();
          try {
            await run(harness);
            return { title, failed: false };
          } catch {
            return { title, failed: true };
          } finally {
            await harness.close();
          }
        }),
      );
      const failing = outcomes
        .filter(({ failed }) => failed)
        .map(({ title }) => title);
      expect(failing).not.toEqual([]);
    });
  }
});
