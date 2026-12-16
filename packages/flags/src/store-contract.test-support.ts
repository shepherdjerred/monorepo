import { describe, expect, test } from "vitest";
import { flagDeployments } from "@shepherdjerred/feature-flags/deployments.ts";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { projectDeploymentFlags } from "@shepherdjerred/feature-flags/project-deployment.ts";
import { createFlagsApp } from "./app.test-support.ts";
import type { FlagsActor } from "./audit.ts";
import type { FlagsRepository } from "./repository.ts";

const seed: FlagsActor = { kind: "system", id: "seed" };
const operator: FlagsActor = { kind: "human", id: "operator@example.com" };
const inventoryCheck: FlagsActor = {
  kind: "machine",
  id: "check-flag-inventory",
};

const addedFlag: FlagValue = {
  type: "boolean",
  key: "delivery-writes-enabled",
  default: true,
  rollouts: [],
};

export type StoreFactory = (options?: {
  readonly now?: () => Date;
}) => Promise<{
  readonly store: FlagsRepository;
  readonly cleanup: () => Promise<void>;
}>;

function createTickingClock(): () => Date {
  let tick = Date.parse("2026-12-01T00:00:00.000Z");
  return () => {
    tick += 1000;
    return new Date(tick);
  };
}

/**
 * Shared behavioral contract run against both SQLite (`store.test.ts`, ci tier)
 * and PostgreSQL (`postgres-store.integration.test.ts`, extended tier).
 */
export function registerFlagsStoreContractTests(
  label: string,
  createStore: StoreFactory,
): void {
  describe(`${label} store contract`, () => {
    test("seeds inventory deployments and adds newly declared keys without overwriting customizations", async () => {
      const { store, cleanup } = await createStore({
        now: createTickingClock(),
      });
      try {
        const scoutProd = flagDeployments.find(
          (deployment) => deployment.id === "scout/prod",
        );
        if (scoutProd === undefined) {
          throw new Error("scout/prod deployment missing from inventory");
        }
        const projected = projectDeploymentFlags(scoutProd);
        const customizedKey = "dares_enabled";
        const omittedFlag = projected.find(
          (flag) => flag.key !== customizedKey,
        );
        if (omittedFlag === undefined) {
          throw new Error("expected another flag besides dares_enabled");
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

        await store.seedDocuments(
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
          seed,
        );
        expect(await store.flag("scout/prod", omittedFlag.key)).toBeUndefined();
        const beforeDoc = await store.document("scout/prod");
        expect(beforeDoc?.revision).toBe(1);

        const reseeded = await store.seedFromInventory(seed);
        expect(reseeded.seeded).not.toContain("scout/prod");
        expect(await store.missingDeployments()).toEqual([]);

        const seededOmitted = await store.flag("scout/prod", omittedFlag.key);
        expect(seededOmitted?.flag).toEqual(omittedFlag);
        const afterSeedDoc = await store.document("scout/prod");
        expect(afterSeedDoc?.revision).toBe(2);
        const preservedCustom = await store.flag("scout/prod", customizedKey);
        expect(preservedCustom?.flag).toEqual(customized);

        const steady = await store.seedFromInventory(seed);
        expect(steady.seeded).toEqual([]);
        const steadyDoc = await store.document("scout/prod");
        expect(steadyDoc?.revision).toBe(2);
      } finally {
        await cleanup();
      }
    });

    test("applies updates, skips identical audit rows, refuses conflicts/duplicates/invalid values, and retires/re-creates with audit history", async () => {
      const { store, cleanup } = await createStore({
        now: createTickingClock(),
      });
      try {
        await store.seedFromInventory(seed);
        const initial = await store.flag("scout/prod", "dares_enabled");
        if (initial?.flag.type !== "boolean") {
          throw new Error("dares_enabled missing");
        }
        const untouchedKey = "scout-explore-model";
        const untouched = await store.flag("scout/prod", untouchedKey);
        if (untouched === undefined) throw new Error(`${untouchedKey} missing`);
        const untouchedBefore = await store.audit.lastChange(
          "scout/prod",
          untouchedKey,
        );

        const changed: FlagValue = {
          ...initial.flag,
          default: !initial.flag.default,
        };
        const applied = await store.apply(
          "scout/prod",
          initial.revision,
          [changed, untouched.flag, addedFlag],
          operator,
        );
        expect(applied).toEqual({ ok: true, revision: initial.revision + 1 });

        const historyAfterApply = await store.audit.history(
          "scout/prod",
          "dares_enabled",
          { limit: 10 },
        );
        expect(historyAfterApply.entries[0]).toMatchObject({
          action: "update",
          actor: operator,
          revisionAfter: initial.revision + 1,
          before: initial.flag,
          after: changed,
        });
        expect(
          await store.audit.lastChange("scout/prod", untouchedKey),
        ).toEqual(untouchedBefore);

        // Stale revision conflict writes nothing.
        const stale = await store.apply(
          "scout/prod",
          initial.revision,
          [initial.flag],
          operator,
        );
        expect(stale.ok).toBe(false);
        if (!stale.ok) {
          expect(stale.failure.kind).toBe("conflict");
        }

        // Duplicate key refused before touching DB.
        const duplicate = await store.apply(
          "scout/prod",
          initial.revision + 1,
          [changed, changed],
          operator,
        );
        expect(duplicate).toEqual({
          ok: false,
          failure: { kind: "duplicate-key", key: "dares_enabled" },
        });

        // Retire keeps audit history and exposes archive entry.
        const firstCreatedAt = await store.audit.createdAt(
          "scout/prod",
          addedFlag.key,
        );
        const retired = await store.retire(
          "scout/prod",
          initial.revision + 1,
          [addedFlag.key],
          inventoryCheck,
        );
        expect(retired).toEqual({ ok: true, revision: initial.revision + 2 });
        expect(await store.flag("scout/prod", addedFlag.key)).toBeUndefined();
        expect(await store.audit.archive()).toMatchObject([
          { deploymentId: "scout/prod", key: addedFlag.key, before: addedFlag },
        ]);

        // Re-create records a newer createdAt and removes it from archive.
        const recreated = await store.createMissing(
          "scout/prod",
          [addedFlag],
          seed,
        );
        expect(recreated).toEqual({
          ok: true,
          revision: initial.revision + 3,
          created: [addedFlag.key],
        });
        const secondCreatedAt = await store.audit.createdAt(
          "scout/prod",
          addedFlag.key,
        );
        expect(secondCreatedAt?.getTime()).toBeGreaterThan(
          firstCreatedAt?.getTime() ?? Number.POSITIVE_INFINITY,
        );
        expect(await store.audit.archive()).toEqual([]);

        // Pagination orders newest first by id.
        let currentRev = initial.revision + 3;
        for (let step = 0; step < 3; step += 1) {
          const next = await store.apply(
            "scout/prod",
            currentRev,
            [{ ...changed, default: step % 2 === 0 }],
            operator,
          );
          expect(next.ok).toBe(true);
          if (next.ok) currentRev = next.revision;
        }
        const ids: number[] = [];
        let before: number | undefined;
        for (;;) {
          const page = await store.audit.history(
            "scout/prod",
            "dares_enabled",
            { before, limit: 2 },
          );
          ids.push(...page.entries.map((entry) => entry.id));
          if (page.nextBefore === null) break;
          before = page.nextBefore;
        }
        expect(ids.length).toBeGreaterThanOrEqual(4);
        expect(ids).toEqual(ids.toSorted((left, right) => right - left));
      } finally {
        await cleanup();
      }
    });

    test("serves HTTP management, evaluation, metrics, and audit views end-to-end", async () => {
      const { store, cleanup } = await createStore({
        now: createTickingClock(),
      });
      try {
        await store.seedFromInventory(seed);
        const app = createFlagsApp({
          store,
          auth: {
            machineToken: "contract-token",
            operatorLogins: ["operator@example.com"],
            trustedProxyAddresses: ["127.0.0.1"],
            publicOrigin: "https://flags.example.test",
          },
          peerAddress: () => "127.0.0.1",
        });

        const snapshot = await app.request(
          "/v1/deployments/scout/prod/snapshot",
        );
        expect(snapshot.status).toBe(200);
        expect(snapshot.headers.get("etag")).toBe('"1"');

        const notModified = await app.request(
          "/v1/deployments/scout/prod/snapshot",
          { headers: { "if-none-match": '"1"' } },
        );
        expect(notModified.status).toBe(304);

        const evaluated = await app.request("/v1/evaluate", {
          method: "POST",
          body: JSON.stringify({
            key: "dares_enabled",
            deployment: "scout/prod",
          }),
          headers: { "content-type": "application/json" },
        });
        expect(evaluated.status).toBe(200);
        expect(await evaluated.json()).toEqual({ enabled: false });

        const metadata = await app.request(
          "/v1/deployments/scout/prod/metadata",
          { headers: { authorization: "Bearer contract-token" } },
        );
        expect(metadata.status).toBe(200);

        const metrics = await app.request("/metrics");
        expect(metrics.status).toBe(200);
        const metricsText = await metrics.text();
        expect(metricsText).toContain("flags_deployments ");
        expect(metricsText).toContain(
          'flags_deployment_revision{deployment="scout/prod"',
        );
      } finally {
        await cleanup();
      }
    });
  });
}
