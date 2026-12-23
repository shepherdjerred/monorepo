import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { ErrorEvent, EventHint } from "@sentry/bun";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { filterScoutBugsinkEvent } from "#src/bugsink-filters.ts";
import { RiotHttpError } from "#src/league/api/client/errors.ts";
import { LlmBudgetExceeded } from "#src/lib/llm-budget.ts";

function makeHint(originalException: unknown): EventHint {
  return { originalException };
}

const baseEvent: ErrorEvent = {
  type: undefined,
  event_id: "test",
};

function discordUpstreamCause(): Error {
  // Stand-in for DiscordUpstreamError: the filter matches its `name`
  // without importing the Prisma-backed module that defines it.
  const cause = new Error("fetch failed");
  cause.name = "DiscordUpstreamError";
  return cause;
}

function taggedEvent(source: string): ErrorEvent {
  return { ...baseEvent, tags: { source } };
}

function makeRiotError(status: number): RiotHttpError {
  return new RiotHttpError({
    status,
    statusText: "Riot upstream error",
    body: null,
    url: "https://na1.api.riotgames.com/test",
    headers: new Headers(),
  });
}

function riotGrouped(status: number): ErrorEvent {
  return {
    ...baseEvent,
    fingerprint: ["riot-http", status.toString(), "na1.api.riotgames.com/test"],
  };
}

/**
 * Random function that returns a value just under 1 — always above any
 * realistic sample rate (≤ 0.5), but still in the legal `Math.random()`
 * range of `[0, 1)`. Using exactly 1 would be wrong because `Math.random`
 * never produces it; the test would diverge from production semantics.
 */
const alwaysDrop = (): number => 0.999999;
/** Random function that always returns 0 (below any sample rate > 0). */
const alwaysSample = (): number => 0;

describe("filterScoutBugsinkEvent — Riot upstream sampling", () => {
  test("drops reviewed Riot upstream failures when not sampled", () => {
    for (const status of [502, 503, 504, 520, 522, 524]) {
      const result = filterScoutBugsinkEvent(
        baseEvent,
        makeHint(makeRiotError(status)),
        alwaysDrop,
      );
      expect(result).toBeNull();
    }
  });

  test("keeps a Riot upstream failure when sampled", () => {
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(makeRiotError(502)),
      alwaysSample,
    );
    expect(result).toEqual(riotGrouped(502));
  });
});

describe("filterScoutBugsinkEvent — Riot upstream sample-rate distribution", () => {
  test("at default 1% rate, ~1 in 100 events are kept (10k iterations)", () => {
    let kept = 0;
    const iterations = 10_000;
    for (let i = 0; i < iterations; i++) {
      const result = filterScoutBugsinkEvent(
        baseEvent,
        makeHint(makeRiotError(502)),
      );
      if (result !== null) {
        kept++;
      }
    }
    // Expected ~100 (1% of 10k); allow a generous binomial margin so the
    // test is not flaky. 3σ for p=0.01, n=10k is ~30, so window 50–160.
    expect(kept).toBeGreaterThan(50);
    expect(kept).toBeLessThan(160);
  });
});

describe("filterScoutBugsinkEvent — Riot upstream sample-rate env override", () => {
  let originalRate: string | undefined;

  beforeEach(() => {
    originalRate = Bun.env["SCOUT_RIOT_5XX_SAMPLE_RATE"];
  });
  afterEach(() => {
    if (originalRate === undefined) {
      delete Bun.env["SCOUT_RIOT_5XX_SAMPLE_RATE"];
    } else {
      Bun.env["SCOUT_RIOT_5XX_SAMPLE_RATE"] = originalRate;
    }
  });

  test("env=0 drops every Riot upstream event regardless of random()", () => {
    Bun.env["SCOUT_RIOT_5XX_SAMPLE_RATE"] = "0";
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(makeRiotError(502)),
      alwaysSample,
    );
    expect(result).toBeNull();
  });

  test("env=1 keeps every Riot upstream event regardless of random()", () => {
    Bun.env["SCOUT_RIOT_5XX_SAMPLE_RATE"] = "1";
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(makeRiotError(502)),
      alwaysDrop,
    );
    expect(result).toEqual(riotGrouped(502));
  });

  test("invalid env value falls back to default 1%", () => {
    Bun.env["SCOUT_RIOT_5XX_SAMPLE_RATE"] = "not-a-number";
    // alwaysDrop returns 1 which is >= 0.01, so the event drops at default rate.
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(makeRiotError(502)),
      alwaysDrop,
    );
    expect(result).toBeNull();
  });

  test("out-of-range env value falls back to default 1%", () => {
    Bun.env["SCOUT_RIOT_5XX_SAMPLE_RATE"] = "1.5";
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(makeRiotError(502)),
      alwaysDrop,
    );
    expect(result).toBeNull();
  });
});

describe("filterScoutBugsinkEvent — keeps non-noise events regardless of sampling", () => {
  test("keeps actionable or unexpected Riot statuses", () => {
    for (const status of [404, 429, 500]) {
      const result = filterScoutBugsinkEvent(
        baseEvent,
        makeHint(makeRiotError(status)),
        alwaysDrop,
      );
      expect(result).toEqual(riotGrouped(status));
    }
  });

  test("keeps a similarly named third-party error with status 502", () => {
    const thirdPartyError = new Error("Third-party API 502");
    Object.defineProperty(thirdPartyError, "name", { value: "GenericError" });
    Object.defineProperty(thirdPartyError, "status", { value: 502 });

    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(thirdPartyError),
      alwaysDrop,
    );
    expect(result).toEqual(baseEvent);
  });

  test("keeps a plain status-bearing object", () => {
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint({ name: "GenericError", status: 502 }),
      alwaysDrop,
    );
    expect(result).toEqual(baseEvent);
  });
});

describe("filterScoutBugsinkEvent — Riot ID Zod filter", () => {
  test("drops ZodError with the riotId regex message", () => {
    const schema = z
      .string()
      .regex(
        /^[\p{L}0-9 ]{3,16}#[\p{L}0-9]{3,5}$/u,
        "Riot ID must be in the format <game_name>#<tag_line>",
      );
    const parseResult = schema.safeParse("not a riot id");
    if (parseResult.success) {
      throw new Error("expected parse to fail");
    }

    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(parseResult.error),
    );
    expect(result).toBeNull();
  });

  test("keeps unrelated ZodError (real schema bug, not boundary noise)", () => {
    const schema = z.object({ foo: z.number() });
    const parseResult = schema.safeParse({ foo: "not a number" });
    if (parseResult.success) {
      throw new Error("expected parse to fail");
    }

    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(parseResult.error),
    );
    expect(result).toEqual(baseEvent);
  });
});

describe("filterScoutBugsinkEvent — LLM budget throttle", () => {
  test("drops LlmBudgetExceeded (designed throttle, counted in Prometheus)", () => {
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(new LlmBudgetExceeded("hourly", 2_135_721, 2_000_000)),
    );
    expect(result).toBeNull();
  });
});

describe("filterScoutBugsinkEvent — Discord upstream failures", () => {
  test("drops the user-facing TRPCError wrapping a Discord outage", () => {
    const error = new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: "Couldn't reach Discord, try again in a moment.",
      cause: discordUpstreamCause(),
    });
    const result = filterScoutBugsinkEvent(baseEvent, makeHint(error));
    expect(result).toBeNull();
  });

  test("drops a raw DiscordUpstreamError", () => {
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(discordUpstreamCause()),
    );
    expect(result).toBeNull();
  });

  test("keeps a TRPCError with an unrelated cause", () => {
    const error = new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "boom",
      cause: new Error("real bug"),
    });
    const result = filterScoutBugsinkEvent(baseEvent, makeHint(error));
    expect(result).toEqual(baseEvent);
  });
});

describe("filterScoutBugsinkEvent — Discord gateway handshake noise", () => {
  const gatewayMessage =
    "WebSocket connection to 'wss://gateway.discord.gg/?v=10&encoding=json' failed: Expected 101 status code";

  test.each(["discord-client", "discord-shard"])(
    "drops gateway noise from the %s handler",
    (source) => {
      const result = filterScoutBugsinkEvent(
        taggedEvent(source),
        makeHint(new Error(gatewayMessage)),
      );
      expect(result).toBeNull();
    },
  );

  test("keeps the same message without a Discord handler tag", () => {
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(new Error(gatewayMessage)),
    );
    expect(result).toEqual(baseEvent);
  });

  test("keeps non-handshake errors from the Discord handlers", () => {
    const event = taggedEvent("discord-client");
    const result = filterScoutBugsinkEvent(
      event,
      makeHint(new Error("something else broke")),
    );
    expect(result).toEqual(event);
  });
});

describe("filterScoutBugsinkEvent — passthrough", () => {
  test("keeps generic errors", () => {
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(new Error("something else broke")),
    );
    expect(result).toEqual(baseEvent);
  });

  test("keeps events with no original exception", () => {
    const result = filterScoutBugsinkEvent(baseEvent, {});
    expect(result).toEqual(baseEvent);
  });
});

function riotErrorAt(status: number, url: string): RiotHttpError {
  return new RiotHttpError({
    status,
    statusText: "Forbidden",
    body: null,
    url,
    headers: new Headers(),
  });
}

function riotFingerprint(status: number, url: string) {
  return filterScoutBugsinkEvent(baseEvent, makeHint(riotErrorAt(status, url)))
    ?.fingerprint;
}

describe("filterScoutBugsinkEvent — grouping", () => {
  test("one issue per Riot status and endpoint, not per match", () => {
    const fingerprints = ["NA1_5012345678", "EUW1_7001"].map(
      (matchId) =>
        filterScoutBugsinkEvent(
          { ...baseEvent, message: `Riot API HTTP 403 for ${matchId}` },
          makeHint(
            riotErrorAt(
              403,
              `https://americas.api.riotgames.com/lol/match/v5/matches/${matchId}/timeline`,
            ),
          ),
        )?.fingerprint,
    );
    expect(fingerprints).toEqual([
      [
        "riot-http",
        "403",
        "americas.api.riotgames.com/lol/match/v5/matches/{matchId}/timeline",
      ],
      [
        "riot-http",
        "403",
        "americas.api.riotgames.com/lol/match/v5/matches/{matchId}/timeline",
      ],
    ]);
  });

  test("statuses and endpoints stay distinct issues", () => {
    const match =
      "https://americas.api.riotgames.com/lol/match/v5/matches/NA1_1";
    expect(riotFingerprint(403, match)).not.toEqual(
      riotFingerprint(500, match),
    );
    expect(riotFingerprint(403, match)).not.toEqual(
      riotFingerprint(403, `${match}/timeline`),
    );
  });

  test("drops still win over grouping", () => {
    expect(
      filterScoutBugsinkEvent(
        baseEvent,
        makeHint(
          riotErrorAt(
            503,
            "https://americas.api.riotgames.com/lol/match/v5/matches/NA1_1",
          ),
        ),
        alwaysDrop,
      ),
    ).toBeNull();
  });
});

describe("filterScoutBugsinkEvent — Riot Spectator 409", () => {
  const spectatorUrl =
    "https://jp1.api.riotgames.com/lol/spectator/v5/active-games/by-summoner/puuid-123";

  test("drops Spectator V5 active-games HTTP 409 as expected upstream unavailability", () => {
    expect(
      filterScoutBugsinkEvent(
        baseEvent,
        makeHint(riotErrorAt(409, spectatorUrl)),
      ),
    ).toBeNull();
  });

  test("preserves non-spectator HTTP 409 errors", () => {
    const matchUrl =
      "https://americas.api.riotgames.com/lol/match/v5/matches/NA1_1";
    expect(
      filterScoutBugsinkEvent(baseEvent, makeHint(riotErrorAt(409, matchUrl))),
    ).toEqual({
      ...baseEvent,
      fingerprint: [
        "riot-http",
        "409",
        "americas.api.riotgames.com/lol/match/v5/matches/{matchId}",
      ],
    });
  });

  test("preserves unexpected non-409 Spectator errors", () => {
    for (const status of [400, 401, 403, 429, 500]) {
      expect(
        filterScoutBugsinkEvent(
          baseEvent,
          makeHint(riotErrorAt(status, spectatorUrl)),
        ),
      ).toEqual({
        ...baseEvent,
        fingerprint: [
          "riot-http",
          status.toString(),
          "jp1.api.riotgames.com/lol/spectator/v5/active-games/by-summoner/{puuid}",
        ],
      });
    }
  });
});

describe("filterScoutBugsinkEvent — DuckDB grouping", () => {
  test("groups DuckDB out-of-memory errors into one issue", () => {
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(
        new Error(
          "Out of Memory Error: failed to allocate data of size 16.0 MiB (1.9 GiB/2.0 GiB used)",
        ),
      ),
    );
    expect(result).toEqual({
      ...baseEvent,
      fingerprint: ["duckdb", "out-of-memory"],
    });
  });

  test("leaves other errors on default grouping", () => {
    const result = filterScoutBugsinkEvent(
      baseEvent,
      makeHint(new Error("Memory usage is Out of Memory Error: high")),
    );
    expect(result?.fingerprint).toBeUndefined();
  });
});
