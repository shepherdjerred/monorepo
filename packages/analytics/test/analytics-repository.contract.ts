/**
 * The `AnalyticsRepository` contract, run on the in-memory twin in the `ci`
 * tier (`analytics-repository.memory.contract.test.ts`) and on PostgreSQL in
 * the `extended` tier
 * (`analytics-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[unique]`, `[order]`, `[txn]`,
 * `[case]`, `[page]`, `[time]`).
 */
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import {
  HOUR_MS,
  acceptEvents,
  analyticsQueryContractCases,
  site,
  webEvent,
} from "./analytics-repository.query-contract.ts";

type AnalyticsHarness = StoreHarness<AnalyticsRepository>;

const ANALYTICS_CONTRACT_START = "2026-12-05T18:00:00.000Z";

const contractCases: readonly StoreContractCase<AnalyticsRepository>[] = [
  {
    title:
      "[unique] seedSites upserts by siteKey and ingestEvents deduplicates by insertId",
    async run(h) {
      expect(await h.store.ping()).toBe(true);
      expect(
        await h.store.seedSites([
          site("scout-prod", "scout-for-lol.com", "tok-scout", [
            "www.scout-for-lol.com",
          ]),
          site("ts-mc", "ts-mc.net", "tok-tsmc"),
        ]),
      ).toBe(2);

      expect(
        await h.store.seedSites([
          site("scout-prod", "updated.scout-for-lol.com", "tok-scout-v2", [
            "alias.scout-for-lol.com",
          ]),
          site("streambot", "streambot.sjer.red", "tok-sb"),
        ]),
      ).toBe(2);

      const sites = await h.store.listSites();
      expect(sites).toHaveLength(3);
      expect(sites.find((s) => s.siteKey === "scout-prod")).toMatchObject({
        hostname: "updated.scout-for-lol.com",
        aliases: ["alias.scout-for-lol.com"],
      });
      expect(
        await h.store.validateWriteToken("scout-prod", "tok-scout-v2"),
      ).toBe(true);
      expect(await h.store.validateWriteToken("scout-prod", "tok-scout")).toBe(
        false,
      );

      const t1 = new Date(h.clock.nowMs() - HOUR_MS).toISOString();
      const t2 = new Date(h.clock.nowMs() - HOUR_MS + 1000).toISOString();
      const { events } = acceptEvents(
        [
          webEvent("$pageview", "ins_1", t1),
          webEvent("cta_click", "ins_2", t2),
        ],
        h.clock.now(),
      );
      expect(await h.store.ingestEvents(events, [])).toEqual({
        inserted: 2,
        duplicates: 0,
      });
      expect(await h.store.ingestEvents(events, [])).toEqual({
        inserted: 0,
        duplicates: 2,
      });
    },
  },
  {
    title:
      "[order] listSites sorts by siteKey ascending, getLiveEvents returns newest first, and getSessionTimeline returns chronological order",
    async run(h) {
      await h.store.seedSites([
        site("zeta-site", "zeta.example.com", "tok-z"),
        site("alpha-site", "alpha.example.com", "tok-a"),
      ]);
      const sites = await h.store.listSites();
      expect(sites.map((s) => s.siteKey)).toEqual(["alpha-site", "zeta-site"]);

      const base = {
        siteKey: "alpha-site",
        host: "alpha.example.com",
        distinctId: "user_ord",
        sessionId: "sess_ord",
      };
      const { events } = acceptEvents(
        [
          webEvent(
            "$pageview",
            "ord_1",
            new Date(h.clock.nowMs() - 3 * HOUR_MS).toISOString(),
            { ...base, pathname: "/step-1" },
          ),
          webEvent(
            "button_click",
            "ord_2",
            new Date(h.clock.nowMs() - 2 * HOUR_MS).toISOString(),
            { ...base, pathname: "/step-2" },
          ),
          webEvent(
            "checkout_done",
            "ord_3",
            new Date(h.clock.nowMs() - 1 * HOUR_MS).toISOString(),
            { ...base, pathname: "/step-3" },
          ),
        ],
        h.clock.now(),
      );
      await h.store.ingestEvents(events, []);

      const live = await h.store.getLiveEvents({
        siteKey: "alpha-site",
        stage: "prod",
        limit: 10,
      });
      expect(live.items.map((e) => e.event)).toEqual([
        "checkout_done",
        "button_click",
        "$pageview",
      ]);

      const timeline = await h.store.getSessionTimeline({
        sessionId: "sess_ord",
      });
      expect(timeline?.events.map((e) => e.event)).toEqual([
        "$pageview",
        "button_click",
        "checkout_done",
      ]);
      expect(
        await h.store.getSessionTimeline({ sessionId: "sess_missing" }),
      ).toBeNull();
    },
  },
  {
    title:
      "[txn] $identify merges anonymous and identified distinctIds across a multi-step person funnel",
    async run(h) {
      await h.store.seedSites([
        site("scout-prod", "scout-for-lol.com", "tok-scout"),
      ]);
      const t1 = new Date(h.clock.nowMs() - 2 * HOUR_MS).toISOString();
      const t2 = new Date(
        h.clock.nowMs() - 2 * HOUR_MS + 300_000,
      ).toISOString();
      const t3 = new Date(
        h.clock.nowMs() - 2 * HOUR_MS + 600_000,
      ).toISOString();
      const { events, actions } = acceptEvents(
        [
          webEvent("$pageview", "fun_1", t1, {
            distinctId: "anon_fun_1",
            sessionId: "sess_fun_1",
          }),
          webEvent("trial_started", "fun_2", t2, {
            distinctId: "anon_fun_1",
            sessionId: "sess_fun_1",
          }),
          {
            event: "$identify",
            distinct_id: "user_fun_1",
            timestamp: t3,
            properties: {
              $anon_distinct_id: "anon_fun_1",
              $insert_id: "fun_ident",
              site_key: "scout-prod",
            },
          },
          {
            event: "subscription_active",
            distinct_id: "user_fun_1",
            timestamp: t3,
            properties: { $insert_id: "fun_3", site_key: "scout-prod" },
          },
        ],
        h.clock.now(),
      );
      await h.store.ingestEvents(events, actions);

      const steps = [
        { event: "$pageview", label: "Visit", filters: [] },
        { event: "trial_started", label: "Trial", filters: [] },
        { event: "subscription_active", label: "Subscribed", filters: [] },
      ];
      const funnel = await h.store.getFunnel(
        {
          days: 14,
          stage: "prod",
          entityKey: "person",
          windowMinutes: 90,
          filters: [],
          steps,
        },
        h.clock.now(),
      );
      expect(funnel.steps.map((s) => s.count)).toEqual([1, 1, 1]);
      expect(funnel.overallConversionRate).toBe(1);
    },
  },
  {
    title:
      "[case] validateWriteToken checks case-sensitive tokens and scopes known siteKeys to their own token",
    async run(h) {
      await h.store.seedSites([
        site("scout-prod", "scout-for-lol.com", "Secret-Token-123"),
        site("ts-mc", "ts-mc.net", "Other-Token-456"),
      ]);
      expect(
        await h.store.validateWriteToken("scout-prod", "Secret-Token-123"),
      ).toBe(true);
      expect(
        await h.store.validateWriteToken("scout-prod", "secret-token-123"),
      ).toBe(false);
      expect(
        await h.store.validateWriteToken("scout-prod", "Other-Token-456"),
      ).toBe(false);
      expect(await h.store.validateWriteToken(null, "Secret-Token-123")).toBe(
        true,
      );
      expect(await h.store.validateWriteToken(null, "unknown-token")).toBe(
        false,
      );
    },
  },
  ...analyticsQueryContractCases,
];

export { ANALYTICS_CONTRACT_START };

export function describeAnalyticsRepositoryContract(
  label: string,
  make: () => Promise<AnalyticsHarness>,
): void {
  describe(`AnalyticsRepository contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
