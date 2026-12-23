import { beforeEach, describe, expect, test, vi } from "vitest";
import { LeaguePuuidSchema } from "@scout-for-lol/data";
import { RiotHttpError } from "#src/league/api/client/errors.ts";

const mocks = vi.hoisted(() => ({
  activeGame: vi.fn(),
  captureException: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

vi.mock("@sentry/bun", () => ({
  captureException: mocks.captureException,
  addBreadcrumb: mocks.addBreadcrumb,
}));

vi.mock("#src/league/api/api.ts", () => ({
  riotClient: {
    spectator: {
      activeGame: mocks.activeGame,
    },
  },
}));

import { getActiveGame } from "#src/league/api/spectator.ts";

const PUUID = LeaguePuuidSchema.parse("p".repeat(78));
const SPECTATOR_URL = `https://jp1.api.riotgames.com/lol/spectator/v5/active-games/by-summoner/${PUUID}`;

function riotHttpError(status: number, statusText: string): RiotHttpError {
  return new RiotHttpError({
    status,
    statusText,
    body: null,
    url: SPECTATOR_URL,
    headers: new Headers(),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getActiveGame", () => {
  test("treats 404 as confirmed not-in-game without reporting to Sentry", async () => {
    mocks.activeGame.mockRejectedValueOnce(riotHttpError(404, "Not Found"));
    await expect(getActiveGame(PUUID, "JAPAN")).resolves.toEqual({
      kind: "not-in-game",
    });
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  test("treats Spectator 409 as expected upstream unavailability without reporting to Sentry", async () => {
    mocks.activeGame.mockRejectedValueOnce(riotHttpError(409, "Conflict"));
    await expect(getActiveGame(PUUID, "JAPAN")).resolves.toEqual({
      kind: "unavailable",
      upstream: true,
      reason: "upstream-409",
    });
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  test("treats 503 as expected upstream unavailability without reporting to Sentry", async () => {
    mocks.activeGame.mockRejectedValueOnce(
      riotHttpError(503, "Service Unavailable"),
    );
    await expect(getActiveGame(PUUID, "JAPAN")).resolves.toEqual({
      kind: "unavailable",
      upstream: true,
      reason: "upstream-503",
    });
    expect(mocks.captureException).not.toHaveBeenCalled();
  });

  test("reports unexpected 500 errors to Sentry", async () => {
    const error = riotHttpError(500, "Internal Server Error");
    mocks.activeGame.mockRejectedValueOnce(error);
    await expect(getActiveGame(PUUID, "JAPAN")).resolves.toEqual({
      kind: "unavailable",
      upstream: false,
      reason: "http-500",
    });
    expect(mocks.captureException).toHaveBeenCalledOnce();
    expect(mocks.captureException).toHaveBeenCalledWith(error, {
      tags: {
        source: "spectator",
        puuid: PUUID,
        region: "JAPAN",
        httpStatus: "500",
      },
    });
  });
});
