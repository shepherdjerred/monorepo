import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import {
  PlayerProfileResponseSchema,
  type PlayerProfileResponse,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  displayPlayerName,
  knownPlayerName,
  UNKNOWN_PLAYER_NAME,
} from "@shepherdjerred/storm-stats/shared/player-name.ts";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";
import { buildPlayerApiUrl } from "./client/api-urls.ts";
import { PlayerIdentityLink } from "./client/components/brand.tsx";
import { PlayerProfileView } from "./client/views/player-profile-view.tsx";

const UUID = "57040000-0000-4000-8000-000000000002";

/** The text a reader sees: markup with tags and attributes removed. */
function visibleText(html: string): string {
  return html.replaceAll(/<[^>]*>/gu, " ");
}

describe("displayPlayerName", () => {
  test("keeps real player names", () => {
    expect(displayPlayerName("AetherialKite", UUID)).toBe("AetherialKite");
    expect(displayPlayerName(".BedrockSteve")).toBe(".BedrockSteve");
  });

  test("replaces missing names and UUID stand-ins with Unknown player", () => {
    for (const name of [
      null,
      undefined,
      "",
      "   ",
      UUID,
      UUID.toUpperCase(),
      UUID.replaceAll("-", ""),
      "Player-57040000",
    ]) {
      expect(displayPlayerName(name, UUID)).toBe(UNKNOWN_PLAYER_NAME);
    }
    expect(knownPlayerName("not-a-uuid-name", "not-a-uuid-name")).toBeNull();
  });
});

describe("PlayerIdentityLink", () => {
  test("shows Unknown player and links by UUID when the name is a UUID", () => {
    const html = renderToStaticMarkup(
      <PlayerIdentityLink uuid={UUID} name={UUID} />,
    );
    expect(visibleText(html)).toContain(UNKNOWN_PLAYER_NAME);
    expect(visibleText(html)).not.toContain(UUID);
    expect(html).toContain(`href="/player/${UUID}"`);
  });

  test("links a named player by name", () => {
    const html = renderToStaticMarkup(
      <PlayerIdentityLink uuid={UUID} name="AetherialKite" nickname={UUID} />,
    );
    expect(visibleText(html)).toContain("AetherialKite");
    expect(visibleText(html)).not.toContain(UUID);
    expect(html).toContain(`href="/player/AetherialKite"`);
  });

  test("renders an unnamed player without a UUID as plain text", () => {
    const html = renderToStaticMarkup(
      <PlayerIdentityLink name={UNKNOWN_PLAYER_NAME} />,
    );
    expect(visibleText(html)).toContain(UNKNOWN_PLAYER_NAME);
    expect(html).not.toContain("href=");
  });
});

async function seededProfile(): Promise<PlayerProfileResponse> {
  const { store, publicApp } = openSeededTestApps(
    new Date("2026-11-22T20:00:00Z"),
  );
  try {
    return PlayerProfileResponseSchema.parse(
      await requestJson(publicApp, buildPlayerApiUrl(UUID)),
    );
  } finally {
    store.close();
  }
}

function renderProfile(playerId: string, data: PlayerProfileResponse): string {
  const client = new QueryClient();
  client.setQueryData(["storm-stats", undefined, buildPlayerApiUrl(playerId)], {
    kind: "data",
    value: data,
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PlayerProfileView
        playerId={playerId}
        tab="overview"
        viewerRole="public"
        onTabChange={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

describe("PlayerProfileView", () => {
  test("never shows the player's UUID", async () => {
    const profile = await seededProfile();
    expect(profile.player.uuid).toBe(UUID);
    const html = renderProfile(profile.player.name, profile);
    expect(visibleText(html)).toContain(profile.player.name);
    expect(visibleText(html)).not.toContain(UUID);
  });

  test("titles an unnamed player Unknown player", async () => {
    const profile = await seededProfile();
    const unnamed: PlayerProfileResponse = {
      ...profile,
      player: { ...profile.player, name: UUID, nickname: UUID },
    };
    const html = renderProfile(UUID, unnamed);
    expect(html).toMatch(/<h1[^>]*>Unknown player<\/h1>/u);
    expect(visibleText(html)).not.toContain(UUID);
  });
});
