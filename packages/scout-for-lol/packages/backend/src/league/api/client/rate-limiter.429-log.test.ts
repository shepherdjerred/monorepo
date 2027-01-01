import { afterEach, describe, expect, test, vi } from "vitest";
import type { RiotPriority } from "./rate-budget-scope.ts";
import { RateLimiter } from "./rate-limiter.ts";

const PLAYER = "synthetic-player-id";
const LIST = `https://europe.api.riotgames.com/lol/match/v5/matches/by-puuid/${PLAYER}/ids?count=5`;

/** Sends one call that Riot answers with these responses, and returns the log. */
async function logOf(
  url: string,
  responses: Response[],
  options: { priority: RiotPriority; maxRetries: number },
): Promise<string[]> {
  const output = vi.spyOn(console, "log").mockReturnValue();
  const limiter = new RateLimiter(
    {},
    { now: () => now, random: () => 0, sleep },
  );
  let now = 0;
  async function sleep(milliseconds: number): Promise<void> {
    now += milliseconds;
  }
  await limiter
    .execute(url, async () => responses.shift() ?? new Response("ok"), options)
    .catch(() => null);
  return output.mock.calls.map((call) => call.map(String).join(" "));
}

function limited(headers: Record<string, string>): Response {
  return new Response("limited", { status: 429, headers });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the log line for a 429", () => {
  test.each([
    "realtime",
    "interactive",
    "backfill",
    "personal",
    "crawl",
  ] as const)(
    "is written for a %s call that is not retried",
    async (priority) => {
      const lines = await logOf(LIST, [limited({ "Retry-After": "12" })], {
        priority,
        maxRetries: 0,
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(
        `429 from Riot API: host=europe endpoint=/lol/match/v5/matches/by-puuid/{puuid}/ids limit_type=unknown retry_after=12s class=${priority} attempt=1 app_count=none method_count=none`,
      );
    },
  );

  test("is written once for each refusal of a retried call", async () => {
    const lines = await logOf(
      LIST,
      [
        limited({ "X-Rate-Limit-Type": "service" }),
        limited({ "X-Rate-Limit-Type": "method", "Retry-After": "3" }),
      ],
      { priority: "realtime", maxRetries: 3 },
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("limit_type=service retry_after=none");
    expect(lines[0]).toContain("attempt=1");
    expect(lines[1]).toContain("limit_type=method retry_after=3s");
    expect(lines[1]).toContain("attempt=2");
  });

  test("shows how full the app's and the endpoint's windows are", async () => {
    const lines = await logOf(
      LIST,
      [
        limited({
          "X-App-Rate-Limit": "500:10,30000:600",
          "X-App-Rate-Limit-Count": "20:10,900:600",
          "X-Method-Rate-Limit": "2000:10",
          "X-Method-Rate-Limit-Count": "7:10",
        }),
      ],
      { priority: "realtime", maxRetries: 0 },
    );
    expect(lines[0]).toContain(
      "app_count=20/500:10,900/30000:600 method_count=7/2000:10",
    );
  });

  test.each([
    LIST,
    `https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${PLAYER}/TAG`,
    `https://europe.api.riotgames.com/not/a/known/path/${PLAYER}`,
  ])("never holds the player or the URL", async (url) => {
    const lines = await logOf(url, [limited({ "Retry-After": "1" })], {
      priority: "realtime",
      maxRetries: 1,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(PLAYER);
    expect(lines[0]).not.toContain("https://");
  });
});
