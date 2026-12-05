import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { flagDeployments } from "@shepherdjerred/feature-flags/deployments.ts";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { projectDeploymentFlags } from "@shepherdjerred/feature-flags/project-deployment.ts";
import { FlagValueSchema } from "./schema.ts";
import { FlagStore } from "./store.ts";

test("seedFromInventory adds newly declared inventory keys to existing deployments without overwriting customized flags", () => {
  const store = FlagStore.open(":memory:");
  try {
    const scoutProd = flagDeployments.find(
      (deployment) => deployment.id === "scout/prod",
    );
    if (scoutProd === undefined) {
      throw new Error("scout/prod deployment missing from inventory");
    }
    const projected = projectDeploymentFlags(scoutProd);
    const customizedKey = "dares_enabled";
    const omittedFlag = projected.find((flag) => flag.key !== customizedKey);
    if (omittedFlag === undefined) {
      throw new Error(
        "expected another flag in scout/prod besides dares_enabled",
      );
    }

    const customized: FlagValue = {
      type: "boolean",
      key: customizedKey,
      default: true,
      rollouts: [
        {
          constraints: [{ property: "server", value: "guild-123" }],
          result: false,
        },
      ],
    };

    // Simulate a database seeded by an older image that lacked `omittedFlag.key`
    // and carried operator customizations on `dares_enabled`.
    store.seedDocuments(
      [
        {
          id: "scout/prod",
          flags: [
            customized,
            ...projected.filter(
              (flag) =>
                flag.key !== customizedKey && flag.key !== omittedFlag.key,
            ),
          ],
        },
      ],
      { kind: "system", id: "seed" },
    );
    expect(store.flag("scout/prod", omittedFlag.key)).toBeUndefined();
    expect(store.document("scout/prod")?.revision).toBe(1);

    const reseeded = store.seedFromInventory({ kind: "system", id: "seed" });
    expect(reseeded.seeded).not.toContain("scout/prod");

    // Newly declared inventory key is now present and revision bumped for ETag clients.
    expect(store.flag("scout/prod", omittedFlag.key)?.flag).toEqual(
      omittedFlag,
    );
    expect(store.document("scout/prod")?.revision).toBe(2);

    // Existing customized flag value and rollout rules remain untouched.
    expect(store.flag("scout/prod", customizedKey)?.flag).toEqual(customized);

    // A subsequent restart with no new keys keeps revision unchanged.
    const steady = store.seedFromInventory({ kind: "system", id: "seed" });
    expect(steady.seeded).toEqual([]);
    expect(store.document("scout/prod")?.revision).toBe(2);
  } finally {
    store.close();
  }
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
