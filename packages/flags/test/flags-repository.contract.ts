/**
 * The `FlagsRepository` contract, run on the in-memory SQLite twin in the `ci`
 * tier (`flags-repository.memory.contract.test.ts`) and on PostgreSQL in the
 * `extended` tier (`flags-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[unique]`, `[order]`,
 * `[txn]`, `[case]`, `[page]`, `[time]`).
 */
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import type { FlagsActor } from "@shepherdjerred/flags/audit.ts";
import type { FlagsRepository } from "@shepherdjerred/flags/repository.ts";

type FlagsContractCase = StoreContractCase<FlagsRepository>;

const SYSTEM_ACTOR: FlagsActor = { kind: "system", id: "seed" };
const HUMAN_ACTOR: FlagsActor = { kind: "human", id: "operator" };

function boolFlag(key: string, defaultValue: boolean): FlagValue {
  return {
    type: "boolean",
    key,
    default: defaultValue,
    rollouts: [],
  };
}

const contractCases: readonly FlagsContractCase[] = [
  {
    title:
      "[unique] seedDocuments is idempotent by deployment id and createMissing skips existing keys",
    async run(h) {
      const first = await h.store.seedDocuments(
        [
          {
            id: "scout/prod",
            flags: [boolFlag("dares_enabled", false)],
          },
        ],
        SYSTEM_ACTOR,
      );
      expect(first.seeded).toEqual(["scout/prod"]);

      const second = await h.store.seedDocuments(
        [
          {
            id: "scout/prod",
            flags: [boolFlag("dares_enabled", true)],
          },
        ],
        SYSTEM_ACTOR,
      );
      expect(second.seeded).toEqual([]);
      expect(await h.store.revision("scout/prod")).toBe(1);

      const added = await h.store.createMissing(
        "scout/prod",
        [
          boolFlag("dares_enabled", true),
          boolFlag("delivery-writes-enabled", true),
        ],
        HUMAN_ACTOR,
      );
      expect(added).toEqual({
        ok: true,
        revision: 2,
        created: ["delivery-writes-enabled"],
      });
      const existing = await h.store.flag("scout/prod", "dares_enabled");
      expect(existing?.flag).toEqual(boolFlag("dares_enabled", false));
    },
  },
  {
    title:
      "[txn] apply enforces optimistic revision concurrency and rejects stale expectedRevision",
    async run(h) {
      await h.store.seedDocuments(
        [{ id: "scout/prod", flags: [boolFlag("dares_enabled", false)] }],
        SYSTEM_ACTOR,
      );

      const ok = await h.store.apply(
        "scout/prod",
        1,
        [boolFlag("dares_enabled", true)],
        HUMAN_ACTOR,
      );
      expect(ok).toEqual({ ok: true, revision: 2 });

      const conflict = await h.store.apply(
        "scout/prod",
        1,
        [boolFlag("dares_enabled", false)],
        HUMAN_ACTOR,
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.failure.kind).toBe("conflict");
      }

      const missing = await h.store.apply(
        "unknown/prod",
        1,
        [boolFlag("dares_enabled", true)],
        HUMAN_ACTOR,
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(missing.failure.kind).toBe("unknown-deployment");
      }
    },
  },
  {
    title:
      "[order] list orders deployments deterministically and document returns sorted flags",
    async run(h) {
      await h.store.seedDocuments(
        [
          {
            id: "zeta/prod",
            flags: [boolFlag("z_flag", false), boolFlag("a_flag", true)],
          },
          {
            id: "alpha/prod",
            flags: [boolFlag("m_flag", false)],
          },
        ],
        SYSTEM_ACTOR,
      );

      const deployments = await h.store.list();
      expect(deployments.map((d) => d.id)).toEqual(["alpha/prod", "zeta/prod"]);

      const doc = await h.store.document("zeta/prod");
      expect(doc?.flags.map((f) => f.key)).toEqual(["a_flag", "z_flag"]);
    },
  },
  {
    title:
      "[case] deployment ids and flag keys are case-sensitive in lookups and evaluation",
    async run(h) {
      await h.store.seedDocuments(
        [{ id: "scout/prod", flags: [boolFlag("dares_enabled", true)] }],
        SYSTEM_ACTOR,
      );

      expect(await h.store.evaluate("scout/prod", "dares_enabled", {})).toEqual(
        { kind: "value", value: true },
      );
      expect(await h.store.evaluate("scout/prod", "DARES_ENABLED", {})).toEqual(
        { kind: "missing" },
      );
      expect(await h.store.evaluate("SCOUT/PROD", "dares_enabled", {})).toEqual(
        { kind: "unknown-deployment" },
      );
    },
  },
  {
    title:
      "[page] audit history paginates newest-first with before cursor and tracks createdAt and lastChange",
    async run(h) {
      await h.store.seedDocuments(
        [{ id: "scout/prod", flags: [boolFlag("dares_enabled", false)] }],
        SYSTEM_ACTOR,
      );
      h.clock.advance(1000);
      await h.store.apply(
        "scout/prod",
        1,
        [boolFlag("dares_enabled", true)],
        HUMAN_ACTOR,
      );
      h.clock.advance(1000);
      await h.store.apply(
        "scout/prod",
        2,
        [boolFlag("dares_enabled", false)],
        HUMAN_ACTOR,
      );

      const page1 = await h.store.audit.history("scout/prod", "dares_enabled", {
        limit: 2,
      });
      expect(page1.entries).toHaveLength(2);
      expect(page1.nextBefore).not.toBeNull();

      const page2 = await h.store.audit.history("scout/prod", "dares_enabled", {
        before: page1.nextBefore ?? undefined,
        limit: 2,
      });
      expect(page2.entries).toHaveLength(1);
      expect(page2.nextBefore).toBeNull();

      const createdAt = await h.store.audit.createdAt(
        "scout/prod",
        "dares_enabled",
      );
      const lastChange = await h.store.audit.lastChange(
        "scout/prod",
        "dares_enabled",
      );
      expect(createdAt).toBeInstanceOf(Date);
      expect(lastChange?.actor).toEqual(HUMAN_ACTOR);
    },
  },
  {
    title:
      "[time] retire removes flag on matching revision, advances revision, and preserves audit trail with clock timestamps",
    async run(h) {
      await h.store.seedDocuments(
        [
          {
            id: "scout/prod",
            flags: [boolFlag("keep_flag", true), boolFlag("retire_me", false)],
          },
        ],
        SYSTEM_ACTOR,
      );
      h.clock.advance(5000);

      const stale = await h.store.retire(
        "scout/prod",
        99,
        ["retire_me"],
        HUMAN_ACTOR,
      );
      expect(stale.ok).toBe(false);

      const retired = await h.store.retire(
        "scout/prod",
        1,
        ["retire_me"],
        HUMAN_ACTOR,
      );
      expect(retired).toEqual({
        ok: true,
        revision: 2,
      });
      expect(await h.store.flag("scout/prod", "retire_me")).toBeUndefined();
      expect(await h.store.evaluate("scout/prod", "retire_me", {})).toEqual({
        kind: "missing",
      });

      const last = await h.store.audit.lastChange("scout/prod", "retire_me");
      expect(last?.action).toBe("retire");
      expect(last?.at.getTime()).toBe(h.clock.nowMs());
    },
  },
];

export function describeFlagsRepositoryContract(
  label: string,
  make: () => Promise<StoreHarness<FlagsRepository>>,
): void {
  describe(`FlagsRepository contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
