import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { FlagValueSchema } from "./schema.ts";
import { asyncFlagsRepository } from "./repository.ts";
import { FlagStore } from "./store.ts";
import { registerFlagsStoreContractTests } from "./store-contract.test-support.ts";

registerFlagsStoreContractTests("SQLite", (options) => {
  const store = FlagStore.open(":memory:", options);
  return Promise.resolve({
    store: asyncFlagsRepository(store),
    cleanup: () => {
      store.close();
      return Promise.resolve();
    },
  });
});

test("caches parsed deployment documents per revision and invalidates on writes and external revision bumps", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "flags-store-cache-"));
  const dbPath = path.join(dir, "flags.sqlite");
  const store = FlagStore.open(dbPath);
  const actor = { kind: "machine", id: "cache-test" } as const;
  try {
    store.seedFromInventory({ kind: "system", id: "seed" });

    // revision() does not read or Zod-parse any flag rows.
    const parseSpy = vi.spyOn(FlagValueSchema, "safeParse");
    expect(store.revision("scout/prod")).toBe(1);
    expect(store.revision("missing/prod")).toBeUndefined();
    expect(parseSpy).not.toHaveBeenCalled();

    // First document() populates the cache; repeated reads reuse the cached document without re-parsing.
    const first = store.document("scout/prod");
    expect(first).toBeDefined();
    const initialParses = parseSpy.mock.calls.length;
    expect(initialParses).toBe(first?.flags.length);

    expect(store.document("scout/prod")).toBe(first);
    expect(store.flag("scout/prod", "dares_enabled")?.revision).toBe(1);
    expect(
      store.evaluate("scout/prod", "dares_enabled", { server: "guild-1" }),
    ).toEqual({ kind: "value", value: false });
    expect(store.evaluate("scout/prod", "not-a-flag", {})).toEqual({
      kind: "missing",
    });
    expect(store.evaluate("missing/prod", "dares_enabled", {})).toEqual({
      kind: "unknown-deployment",
    });
    expect(parseSpy).toHaveBeenCalledTimes(initialParses);

    // apply() invalidates the cached document so subsequent reads see the new value and revision.
    const existing = store.flag("scout/prod", "dares_enabled");
    if (existing?.flag.type !== "boolean") {
      throw new Error("dares_enabled missing");
    }
    const applied = store.apply(
      "scout/prod",
      existing.revision,
      [{ ...existing.flag, default: true }],
      actor,
    );
    expect(applied).toEqual({ ok: true, revision: 2 });
    expect(store.evaluate("scout/prod", "dares_enabled", {})).toEqual({
      kind: "value",
      value: true,
    });
    const afterApply = store.document("scout/prod");
    expect(afterApply?.revision).toBe(2);
    expect(afterApply).not.toBe(first);

    // createMissing() and retire() invalidate the cache as well.
    const added: FlagValue = {
      type: "boolean",
      key: "delivery-writes-enabled",
      default: true,
      rollouts: [],
    };
    const created = store.createMissing("scout/prod", [added], actor);
    expect(created).toEqual({
      ok: true,
      revision: 3,
      created: ["delivery-writes-enabled"],
    });
    expect(store.evaluate("scout/prod", added.key, {})).toEqual({
      kind: "value",
      value: true,
    });

    const retired = store.retire("scout/prod", 3, [added.key], actor);
    expect(retired).toEqual({ ok: true, revision: 4 });
    expect(store.flag("scout/prod", added.key)).toBeUndefined();
    expect(store.evaluate("scout/prod", added.key, {})).toEqual({
      kind: "missing",
    });

    // External SQLite writes that bump deployment.revision also bust the cache.
    const external = new Database(dbPath);
    try {
      const flipped: FlagValue = { ...existing.flag, default: false };
      external
        .query("UPDATE flag SET body = ? WHERE deployment_id = ? AND key = ?")
        .run(JSON.stringify(flipped), "scout/prod", "dares_enabled");
      external
        .query("UPDATE deployment SET revision = revision + 1 WHERE id = ?")
        .run("scout/prod");
    } finally {
      external.close();
    }
    expect(store.revision("scout/prod")).toBe(5);
    expect(store.evaluate("scout/prod", "dares_enabled", {})).toEqual({
      kind: "value",
      value: false,
    });
  } finally {
    vi.restoreAllMocks();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
