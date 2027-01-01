import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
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

it("plans the shipped Winter Vigil across New Year with its December occurrence year", async () => {
  const { planStormSeasonalAnnouncements } =
    stormSeasonalAnnouncementActivities;
  await expect(
    planStormSeasonalAnnouncements("2026-12-24"),
  ).resolves.toMatchObject([
    { eventId: "winter_vigil", kind: "start", year: 2026 },
  ]);
  await expect(
    planStormSeasonalAnnouncements("2027-01-01"),
  ).resolves.toMatchObject([
    { eventId: "winter_vigil", kind: "lastDay", year: 2026, forum: null },
  ]);
});

it("rejects an invalid seasonal date without retrying", async () => {
  await expect(
    stormSeasonalAnnouncementActivities.planStormSeasonalAnnouncements(
      "2026-12-32",
    ),
  ).rejects.toMatchObject({
    type: "InvalidSeasonalCalendarInput",
    nonRetryable: true,
  });
});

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
        discordImages: [],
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

  it("appends the forum link and attaches image embeds when provided", async () => {
    const send = vi.fn((_url: string, _request: RequestInit) =>
      Promise.resolve(Response.json({ id: messageId, channel_id: channel })),
    );
    const forumUrl = "https://ts-mc.net/threads/winter-vigil.42/";
    const images = [
      "https://ts-mc.net/media/winter-vigil/snowy-spawn.webp",
      "https://ts-mc.net/media/winter-vigil/vigil-lantern.webp",
    ];
    await expect(
      sendStormSeasonalDiscord(
        { ...announcement, forumUrl, images },
        channel,
        "fixture",
        send,
      ),
    ).resolves.toBe(messageId);
    const body = send.mock.calls[0]?.[1].body;
    if (typeof body !== "string")
      throw new TypeError("Expected a JSON request body");
    expect(JSON.parse(body)).toMatchObject({
      content: `${announcement.discord}\n\nFull details: ${forumUrl}`,
      embeds: images.map((url) => ({ image: { url } })),
    });
  });

  it("does not duplicate an existing forum URL and keeps content within 2000 characters", async () => {
    const send = vi.fn((_url: string, _request: RequestInit) =>
      Promise.resolve(Response.json({ id: messageId, channel_id: channel })),
    );
    const forumUrl = "https://ts-mc.net/threads/winter-vigil.42/";
    await sendStormSeasonalDiscord(
      {
        ...announcement,
        discord: `Winter Vigil is live! Read more at ${forumUrl}`,
        forumUrl,
      },
      channel,
      "fixture",
      send,
    );
    const firstBody = send.mock.calls[0]?.[1].body;
    if (typeof firstBody !== "string")
      throw new TypeError("Expected a JSON request body");
    expect(JSON.parse(firstBody)).toMatchObject({
      content: `Winter Vigil is live! Read more at ${forumUrl}`,
    });

    await sendStormSeasonalDiscord(
      {
        ...announcement,
        discord: "a".repeat(1995),
        forumUrl,
      },
      channel,
      "fixture",
      send,
    );
    const secondBody = send.mock.calls[1]?.[1].body;
    if (typeof secondBody !== "string")
      throw new TypeError("Expected a JSON request body");
    const parsed = z
      .object({ content: z.string() })
      .parse(JSON.parse(secondBody));
    expect(parsed.content.length).toBeLessThanOrEqual(2000);
    expect(parsed.content.endsWith(`\n\nFull details: ${forumUrl}`)).toBe(true);
  });
});
