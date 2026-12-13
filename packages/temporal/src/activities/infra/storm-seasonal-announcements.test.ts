import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sendStormSeasonalDiscord,
  stormSeasonalAnnouncementActivities,
} from "./storm-seasonal-announcements.ts";

const announcement = {
  eventId: "winter_vigil",
  year: 2026,
  kind: "start",
  discord: "The Winter Vigil has begun!",
} as const;
const channel = "123456789012345678";
const messageId = "987654321098765432";

it("rejects publication preparation outside the production namespace", async () => {
  const environment = new MockActivityEnvironment({ namespace: "beta" });
  await expect(
    environment.run(
      stormSeasonalAnnouncementActivities.prepareStormSeasonalAnnouncements,
      "2026-12-24T18:00:00.000Z",
    ),
  ).rejects.toMatchObject({
    type: "InvalidSeasonalCalendarNamespace",
    nonRetryable: true,
  });
});

describe("seasonal Discord delivery", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("publishes through the configured announcements channel", async () => {
    const destination = "1119119161533157399";
    const send = vi.fn((_url: string, _request: RequestInit) =>
      Promise.resolve(
        Response.json({ id: messageId, channel_id: destination }),
      ),
    );
    vi.stubEnv("STORM_DISCORD_BOT_TOKEN", "fixture");
    vi.stubGlobal("fetch", send);
    await expect(
      stormSeasonalAnnouncementActivities.publishStormSeasonalDiscord({
        ...announcement,
        inGame: "The Winter Vigil has begun!",
        forum: null,
      }),
    ).resolves.toBe(messageId);
    expect(send.mock.calls.map(([url]) => url)).toEqual([
      `https://discord.com/api/v10/channels/${destination}/messages`,
    ]);
  });

  it("uses a stable nonce and verifies the returned message channel", async () => {
    const send = vi.fn((_url: string, _request: RequestInit) =>
      Promise.resolve(Response.json({ id: messageId, channel_id: channel })),
    );
    await expect(
      sendStormSeasonalDiscord(announcement, channel, "fixture", send),
    ).resolves.toBe(messageId);
    await sendStormSeasonalDiscord(announcement, channel, "fixture", send);
    expect(send).toHaveBeenCalledTimes(2);
    const [first, second] = send.mock.calls;
    expect(first?.[0]).toBe(
      `https://discord.com/api/v10/channels/${channel}/messages`,
    );
    expect(first?.[1].body).toBe(second?.[1].body);
    const body = first?.[1].body;
    if (typeof body !== "string")
      throw new TypeError("Expected a JSON request body");
    expect(JSON.parse(body)).toEqual({
      content: announcement.discord,
      nonce: expect.stringMatching(/^[\w-]{25}$/u),
      enforce_nonce: true,
      allowed_mentions: { parse: [] },
    });
    await expect(
      sendStormSeasonalDiscord(announcement, channel, "fixture", () =>
        Promise.resolve(
          Response.json({ id: messageId, channel_id: messageId }),
        ),
      ),
    ).rejects.toThrow("different seasonal announcements channel");
  });

  it.each([
    [403, true],
    [429, false],
    [503, false],
  ])("classifies HTTP %d", async (status, nonRetryable) => {
    await expect(
      sendStormSeasonalDiscord(announcement, channel, "fixture", () =>
        Promise.resolve(new Response(null, { status })),
      ),
    ).rejects.toMatchObject({ nonRetryable });
  });
});
