import { inspect } from "node:util";
import { afterEach, expect, test, vi } from "vitest";
import { createLogger } from "#src/logger.ts";
import {
  RiotBudgetRefusedError,
  RiotHttpError,
  RiotTransportError,
} from "./errors.ts";
import { RateLimiter } from "./rate-limiter.ts";

const PLAYER = "synthetic-player";
const URLS = [
  `https://europe.api.riotgames.com/lol/match/v5/matches/by-puuid/${PLAYER}/ids?count=5`,
  `https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${PLAYER}/TAG`,
  `https://euw1.api.riotgames.com/lol/spectator/v5/active-games/by-summoner/${PLAYER}`,
  `https://euw1.api.riotgames.com/lol/champion-mastery/v4/champion-masteries/by-puuid/${PLAYER}/top?count=3`,
];

const ERRORS = {
  RiotHttpError: (url: string) =>
    new RiotHttpError({
      status: 404,
      statusText: "Not Found",
      body: { message: `No results for ${PLAYER}` },
      url,
      headers: new Headers(),
    }),
  RiotTransportError: (url: string) =>
    new RiotTransportError(url, new TypeError("Unable to connect")),
  RiotBudgetRefusedError: (url: string) =>
    new RiotBudgetRefusedError(url, { reason: "retry-after", waitMs: 1 }),
};

const CASES = Object.entries(ERRORS).flatMap(([name, make]) =>
  URLS.map((url) => ({ name, url, make })),
);

afterEach(() => {
  vi.restoreAllMocks();
});

test.each(CASES)("$name shows no player for $url", ({ url, make }) => {
  const error = make(url);
  const output = vi.spyOn(console, "log").mockReturnValue();
  const logger = createLogger("private-data-test");
  logger.error("failed", error);
  logger.error("failed", { error });
  const logged = output.mock.calls.flat().map(String).join("\n");

  expect(logged).toContain("api.riotgames.com");
  for (const text of [logged, inspect(error), JSON.stringify(error)]) {
    expect(text).not.toContain(PLAYER);
  }
  expect(error.url).toBe(url);
});

test("a real network error kept as the cause shows no player", async () => {
  // Port 1 refuses the connection. Bun puts the URL in a field that can be
  // overwritten but not deleted, which a made-up error doesn't copy.
  const refused: unknown = await fetch(`http://127.0.0.1:1/${PLAYER}`).catch(
    (error: unknown) => error,
  );
  expect(inspect(refused)).toContain(PLAYER);

  const output = vi.spyOn(console, "log").mockReturnValue();
  const error = new RiotTransportError(URLS[0] ?? "", refused);
  createLogger("private-data-test").error("failed", { error });
  const logged = output.mock.calls.flat().map(String).join("\n");

  expect(logged).toContain("ECONNREFUSED");
  for (const text of [logged, inspect(error)]) {
    expect(text).not.toContain(PLAYER);
  }
});

test("the warning for a retried outage shows no player", async () => {
  const output = vi.spyOn(console, "log").mockReturnValue();
  const responses = [new Response("", { status: 503 }), new Response("ok")];
  const limiter = new RateLimiter(
    {},
    { now: () => 0, random: () => 0, sleep: () => Promise.resolve() },
  );
  await limiter.execute(
    `https://europe.api.riotgames.com/lol/match/v5/matches/by-puuid/${PLAYER}/ids`,
    async () => responses.shift() ?? new Response("ok"),
  );
  const logged = output.mock.calls.flat().map(String).join("\n");
  expect(logged).toContain("503 from Riot API");
  expect(logged).not.toContain(PLAYER);
});
