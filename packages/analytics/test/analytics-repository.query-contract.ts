import type { StoreContractCase } from "@shepherdjerred/test-postgres/contract";
import { expect } from "vitest";
import {
  normalizeNativeEvent,
  type NormalizedEvent,
  type PersonAction,
} from "#domain/normalize.ts";
import type {
  AnalyticsRepository,
  SiteSeedInput,
} from "#infrastructure/repository.ts";

export type RawEvent = Parameters<typeof normalizeNativeEvent>[0];

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export function site(
  siteKey: string,
  hostname: string,
  writeToken: string,
  aliases: readonly string[] = [],
): SiteSeedInput {
  return { siteKey, hostname, aliases, writeToken };
}

export function webEvent(
  event: string,
  insertId: string,
  timestamp: string,
  opts: {
    readonly siteKey?: string;
    readonly host?: string;
    readonly distinctId?: string;
    readonly sessionId?: string;
    readonly pathname?: string;
  } = {},
): RawEvent {
  return {
    event,
    insertId,
    timestamp,
    siteKey: opts.siteKey ?? "scout-prod",
    host: opts.host ?? "scout-for-lol.com",
    distinctId: opts.distinctId ?? "anon_1",
    sessionId: opts.sessionId ?? "sess_1",
    pathname: opts.pathname ?? "/pricing",
  };
}

export function acceptEvents(
  raws: readonly RawEvent[],
  now: Date,
): { readonly events: NormalizedEvent[]; readonly actions: PersonAction[] } {
  const events: NormalizedEvent[] = [];
  const actions: PersonAction[] = [];
  for (const raw of raws) {
    const res = normalizeNativeEvent(raw, { now });
    if (res.status !== "accepted") {
      throw new Error(`Expected accepted event, got ${res.status}`);
    }
    events.push(res.event);
    if (res.personAction !== null) actions.push(res.personAction);
  }
  return { events, actions };
}

export const analyticsQueryContractCases: readonly StoreContractCase<AnalyticsRepository>[] =
  [
    {
      title:
        "[page] getLiveEvents paginates with before cursor, enforces limit, and filters by siteKey and event",
      async run(h) {
        await h.store.seedSites([
          site("site-a", "a.example.com", "tok-a"),
          site("site-b", "b.example.com", "tok-b"),
        ]);
        const siteA = { siteKey: "site-a", host: "a.example.com" };
        const { events } = acceptEvents(
          [
            webEvent(
              "$pageview",
              "p1",
              new Date(h.clock.nowMs() - 4 * HOUR_MS).toISOString(),
              { ...siteA, distinctId: "u1", sessionId: "s1" },
            ),
            webEvent(
              "custom_ev",
              "p2",
              new Date(h.clock.nowMs() - 3 * HOUR_MS).toISOString(),
              { ...siteA, distinctId: "u1", sessionId: "s1" },
            ),
            webEvent(
              "custom_ev",
              "p3",
              new Date(h.clock.nowMs() - 2 * HOUR_MS).toISOString(),
              { ...siteA, distinctId: "u2", sessionId: "s2" },
            ),
            webEvent(
              "custom_ev",
              "p4",
              new Date(h.clock.nowMs() - 1 * HOUR_MS).toISOString(),
              {
                siteKey: "site-b",
                host: "b.example.com",
                distinctId: "u3",
                sessionId: "s3",
              },
            ),
          ],
          h.clock.now(),
        );
        await h.store.ingestEvents(events, []);

        const limited = await h.store.getLiveEvents({
          siteKey: "site-a",
          stage: "prod",
          limit: 2,
        });
        expect(limited.items).toHaveLength(2);
        expect(limited.nextBefore).not.toBeNull();

        const page2 = await h.store.getLiveEvents({
          siteKey: "site-a",
          stage: "prod",
          limit: 2,
          before: limited.nextBefore ?? undefined,
        });
        expect(page2.items).toHaveLength(1);
        expect(page2.nextBefore).toBeNull();

        const filtered = await h.store.getLiveEvents({
          siteKey: "site-a",
          stage: "prod",
          event: "custom_ev",
          limit: 10,
        });
        expect(filtered.items).toHaveLength(2);
        expect(filtered.items.every((e) => e.siteKey === "site-a")).toBe(true);
        expect(filtered.items.every((e) => e.event === "custom_ev")).toBe(true);
      },
    },
    {
      title:
        "[time] getOverview respects explicit now window cutoffs and excludes out-of-window events",
      async run(h) {
        await h.store.seedSites([
          site("scout-prod", "scout-for-lol.com", "tok-scout"),
        ]);
        const { events } = acceptEvents(
          [
            webEvent(
              "$pageview",
              "t_old",
              new Date(h.clock.nowMs() - 20 * DAY_MS).toISOString(),
              {
                distinctId: "old_user",
                sessionId: "sess_old",
                pathname: "/old",
              },
            ),
            webEvent(
              "$pageview",
              "t_new",
              new Date(h.clock.nowMs() - 1 * DAY_MS).toISOString(),
              {
                distinctId: "new_user",
                sessionId: "sess_new",
                pathname: "/new",
              },
            ),
          ],
          h.clock.now(),
        );
        await h.store.ingestEvents(events, []);

        const overview7 = await h.store.getOverview(
          { days: 7, stage: "prod" },
          h.clock.now(),
        );
        const overview30 = await h.store.getOverview(
          { days: 30, stage: "prod" },
          h.clock.now(),
        );
        expect(overview7.totals.pageviewsWindow).toBe(1);
        expect(overview30.totals.pageviewsWindow).toBe(2);
      },
    },
  ];
