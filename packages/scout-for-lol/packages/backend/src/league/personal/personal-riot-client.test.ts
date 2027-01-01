import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { LeaguePuuidSchema, RiotMatchIdSchema } from "@scout-for-lol/data";
import { RiotBudgetLedger } from "#src/league/api/client/rate-budget.ts";
import { riotApiRequestDurationSeconds } from "#src/metrics/riot-rate-limit.ts";
import { createPersonalRiotClient } from "./personal-riot-client.ts";
import { PersonalRiotError } from "./personal-riot-error.ts";

const puuid = LeaguePuuidSchema.parse("p".repeat(78));
const matchId = RiotMatchIdSchema.parse("EUW1_5312279829");

function client(respond: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [];
  const api = createPersonalRiotClient({
    apiKey: "secret-key",
    ledger: new RiotBudgetLedger({ clock: Date.now }),
    fetchFn: async (input) => {
      const url = input instanceof Request ? input.url : input.toString();
      urls.push(url);
      return await respond(url);
    },
  });
  return { api, urls };
}

async function failure(read: Promise<unknown>): Promise<PersonalRiotError> {
  try {
    await read;
  } catch (error) {
    if (error instanceof PersonalRiotError) return error;
    throw error;
  }
  throw new Error("the read did not fail");
}

describe("personal Riot client", () => {
  test("reads the six endpoints", async () => {
    const { api, urls } = client((url) => {
      if (url.includes("/region/")) {
        return Response.json({ puuid, game: "lol", region: "euw1" });
      }
      return Response.json(url.includes("/ids") ? [matchId] : {});
    });
    await api.matchIds(puuid, "EUROPE", { count: 20 });
    await api.match(matchId, "EUROPE");
    await api.timeline(matchId, "EUROPE");
    await api.leagueEntries(puuid, "EUW1");
    await api.activeGame(puuid, "EUW1");
    expect(await api.region(puuid)).toEqual({
      kind: "supported",
      region: "EU_WEST",
    });
    const paths = urls.map((url) => new URL(url).pathname);
    expect(paths).toEqual([
      `/lol/match/v5/matches/by-puuid/${puuid}/ids`,
      `/lol/match/v5/matches/${matchId}`,
      `/lol/match/v5/matches/${matchId}/timeline`,
      `/lol/league/v4/entries/by-puuid/${puuid}`,
      `/lol/spectator/v5/active-games/by-summoner/${puuid}`,
      `/riot/account/v1/region/by-game/lol/by-puuid/${puuid}`,
    ]);
  });

  test("names a platform Scout does not support, and refuses an unknown one", async () => {
    let region = "me1";
    const { api } = client(() => Response.json({ puuid, game: "lol", region }));
    expect(await api.region(puuid)).toEqual({
      kind: "unsupported",
      platform: "ME1",
    });
    region = "moon1";
    expect(await failure(api.region(puuid))).toMatchObject({
      code: "riot_invalid",
    });
  });

  test.each([
    [404, "riot_404"],
    [403, "riot_403"],
    [503, "riot_503"],
  ])("a %i is one request and the code %s", async (status, code) => {
    const { api, urls } = client(() => new Response("{}", { status }));
    expect(await failure(api.match(matchId, "EUROPE"))).toMatchObject({ code });
    expect(urls).toHaveLength(1);
  });

  test("a 429 is not retried, and the next call is refused unsent", async () => {
    const { api, urls } = client(
      () =>
        new Response("{}", { status: 429, headers: { "retry-after": "7" } }),
    );
    const limited = await failure(api.match(matchId, "EUROPE"));
    expect(limited).toMatchObject({ code: "riot_429", waitMs: 7000 });
    const refused = await failure(api.match(matchId, "EUROPE"));
    expect(refused.code).toBe("riot_budget");
    expect(refused.waitMs).toBeGreaterThan(0);
    expect(urls).toHaveLength(1);
  });

  test("no failure carries the URL, the player, the game or the key", async () => {
    const answers: [string, () => Response | Promise<Response>][] = [
      ["riot_500", () => new Response(`no ${puuid}`, { status: 500 })],
      ["riot_transport", () => Promise.reject(new Error(`lost ${puuid}`))],
      ["riot_invalid", () => new Response("not json")],
      ["riot_invalid", () => Response.json([`bad ${puuid}`])],
      ["riot_429", () => new Response("{}", { status: 429 })],
    ];
    for (const [code, answer] of answers) {
      const { api } = client(answer);
      const error = await failure(api.matchIds(puuid, "EUROPE", {}));
      expect(error.code).toBe(code);
      const everything = `${inspect(error, { depth: 10, showHidden: true })}${error.stack ?? ""}`;
      for (const secret of [puuid, "riotgames", "secret-key"]) {
        expect(everything).not.toContain(secret);
      }
      // The next call names a game: refused after the 429, answered otherwise.
      const next = await Promise.allSettled([api.match(matchId, "EUROPE")]);
      expect(inspect(next, { depth: 10 })).not.toContain(matchId);
    }
  });

  test("times each call by class and endpoint", async () => {
    riotApiRequestDurationSeconds.reset();
    const { api } = client(() => Response.json({}));
    await api.match(matchId, "EUROPE");
    const { values } = await riotApiRequestDurationSeconds.get();
    const count = values.find((value) => value.metricName?.endsWith("_count"));
    expect(count).toMatchObject({
      value: 1,
      labels: {
        priority: "personal",
        method: "/lol/match/v5/matches/{matchId}",
      },
    });
  });
});
