import { Temporal } from "@js-temporal/polyfill";

import type { InvestigateRoutesOptions } from "#server/investigate-routes";
import { toContractDate } from "#shared/time";

/** Fixture PromQL, Loki, and Tempo backends for `bun run dev:fixture` and e2e. */
export function createFixtureInvestigateOptions(): InvestigateRoutesOptions {
  return {
    verifyOperator: () => Promise.resolve({ login: "fixture" }),
    series: {
      range: (req) => {
        const points: [number, number][] = [];
        const step = Math.max(60, req.stepSeconds);
        for (let ts = req.startSeconds; ts <= req.endSeconds; ts += step) {
          const wave = Math.sin((ts - req.startSeconds) / 600) * 0.14 + 0.32;
          points.push([ts, Number(wave.toFixed(3))]);
        }
        return Promise.resolve([
          { metric: { pod: "hub-0" }, points },
          {
            metric: { pod: "scout-worker-0" },
            points: points.map(([ts, v]) => [
              ts,
              Number((v * 0.65).toFixed(3)),
            ]),
          },
        ]);
      },
      scalar: () => Promise.resolve(0.32),
    },
    loki: {
      queryLokiRange: (req) => {
        const baseMs = req.toMs - 120_000;
        return Promise.resolve({
          status: "success",
          data: {
            resultType: "streams",
            result: [
              {
                stream: {
                  namespace: "alert-dashboard",
                  service_name: "alert-dashboard",
                  detected_level: "info",
                },
                values: [
                  [
                    `${String(baseMs + 90_000)}000000`,
                    '{"level":"info","message":"Federated search completed in 42ms","sources":7}',
                  ],
                  [
                    `${String(baseMs + 45_000)}000000`,
                    '{"level":"warn","message":"Tracker upstream latency elevated (410ms)","route":"/api/tracker/trpc"}',
                  ],
                ],
              },
              {
                stream: {
                  namespace: "scout-prod",
                  service_name: "scout-for-lol",
                  detected_level: "error",
                },
                values: [
                  [
                    `${String(baseMs + 10_000)}000000`,
                    '{"level":"error","message":"Riot API rate limit 429; backing off 5s","region":"na1"}',
                  ],
                ],
              },
            ],
          },
        });
      },
    },
    tempo: {
      search: (req) =>
        Promise.resolve({
          truncated: false,
          traces: [
            {
              traceId: "abcdef0123456789abcdef0123456789",
              rootServiceName: "alert-dashboard",
              rootTraceName: "GET /api/v1/search",
              startedAt: toContractDate(
                Temporal.Instant.fromEpochMilliseconds(
                  req.end.getTime() - 90_000,
                ),
              ),
              durationMs: 142,
              spanCount: 3,
              errorCount: 0,
            },
            {
              traceId: "1234567890abcdef1234567890abcdef",
              rootServiceName: "scout-for-lol",
              rootTraceName: "POST /matches/sync",
              startedAt: toContractDate(
                Temporal.Instant.fromEpochMilliseconds(
                  req.end.getTime() - 180_000,
                ),
              ),
              durationMs: 620,
              spanCount: 2,
              errorCount: 1,
            },
          ],
        }),
      getTrace: (traceId) => {
        const startMs = Temporal.Now.instant().epochMilliseconds - 90_000;
        const isErr = traceId.startsWith("1234");
        return Promise.resolve({
          traceId,
          spans: [
            {
              traceId,
              spanId: "span-root-1",
              parentSpanId: null,
              name: isErr ? "POST /matches/sync" : "GET /api/v1/search",
              startTimeUnixNano: `${String(startMs)}000000`,
              endTimeUnixNano: `${String(startMs + (isErr ? 620 : 142))}000000`,
              status: isErr ? "error" : "ok",
              statusMessage: isErr ? "Upstream 429 rate limited" : null,
              serviceName: isErr ? "scout-for-lol" : "alert-dashboard",
              scopeName: "http.server",
              attributes: { "http.status_code": isErr ? 429 : 200 },
              resourceAttributes: {
                "service.name": isErr ? "scout-for-lol" : "alert-dashboard",
              },
              events: [],
            },
            {
              traceId,
              spanId: "span-child-1",
              parentSpanId: "span-root-1",
              name: isErr ? "riot.fetchMatch" : "tracker.trpc.search.query",
              startTimeUnixNano: `${String(startMs + 18)}000000`,
              endTimeUnixNano: `${String(startMs + (isErr ? 580 : 96))}000000`,
              status: isErr ? "error" : "ok",
              statusMessage: isErr ? "429 Too Many Requests" : null,
              serviceName: isErr ? "scout-for-lol" : "tracker",
              scopeName: "http.client",
              attributes: { "peer.service": isErr ? "riot-api" : "tracker" },
              resourceAttributes: {
                "service.name": isErr ? "scout-for-lol" : "tracker",
              },
              events: [],
            },
          ],
        });
      },
    },
  };
}
