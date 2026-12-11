import { describe, expect, it, vi } from "vitest";
import { sendStormSeasonalDiscord } from "./storm-seasonal-announcements.ts";

const announcement = {
  eventId: "winter_vigil",
  year: 2026,
  kind: "start",
  discord: "The Winter Vigil has begun!",
} as const;
const channel = "123456789012345678";
const messageId = "987654321098765432";

describe("seasonal Discord delivery", () => {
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
