/**
 * Tests for Guild Create Event Handler
 */

import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { handleGuildCreate } from "#src/discord/events/guild-create.ts";
import { ChannelType } from "discord.js";
import { mockGuild, mockTextChannel } from "#src/testing/discord-mocks.ts";
import { testGuildId, testAccountId } from "#src/testing/test-ids.ts";

const MessageSchema = z.object({ content: z.string() });

function createTestGuild(options: {
  id: string;
  memberCount?: number;
  available?: boolean;
  name?: string;
  systemChannel?: ReturnType<typeof mockTextChannel> | null;
  fetchChannels?: () => Promise<Map<unknown, unknown>>;
}) {
  return mockGuild({
    name: options.name ?? "Test Server",
    id: testGuildId(options.id),
    ...(options.memberCount === undefined
      ? {}
      : { memberCount: options.memberCount }),
    ...(options.available === undefined
      ? {}
      : { available: options.available }),
    systemChannel: options.systemChannel ?? null,
    channels: {
      fetch: vi.fn(options.fetchChannels ?? (() => Promise.resolve(new Map()))),
    },
    members: {
      me: { id: testAccountId("999") },
    },
    client: {
      user: { id: testAccountId("999") },
    },
  });
}

function createWritableTextChannel(
  name: string,
  send: ReturnType<typeof vi.fn>,
) {
  return mockTextChannel({
    type: ChannelType.GuildText,
    name,
    permissionsFor: vi.fn(() => ({
      has: vi.fn(() => true),
    })),
    send,
  });
}

function getSentContent(sendMock: ReturnType<typeof vi.fn>): string {
  const firstCall: unknown = sendMock.mock.calls[0]?.[0];
  const result = MessageSchema.safeParse(firstCall);
  if (!result.success) {
    throw new Error(`Invalid message structure: ${result.error.message}`);
  }
  return result.data.content;
}

describe("handleGuildCreate", () => {
  it("should send welcome message to system channel when available", async () => {
    const sendMock = vi.fn((_msg: unknown) => Promise.resolve({}));
    const guild = createTestGuild({
      id: "123",
      memberCount: 100,
      systemChannel: createWritableTextChannel("general", sendMock),
    });

    await handleGuildCreate(guild);

    expect(sendMock).toHaveBeenCalledTimes(1);
    const content = getSentContent(sendMock);
    expect(content).toContain("Thanks for adding Scout");
    // Leads with the web dashboard; lightweight commands are the optional path.
    expect(content).toContain("https://scout-for-lol.com/app/");
    expect(content).toContain("https://scout-for-lol.com/docs/");
    expect(content).toContain("/help");
    expect(content).toContain("/track");
    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        components: expect.arrayContaining([expect.anything()]),
      }),
    );
  });

  it("should find first available text channel if system channel unavailable", async () => {
    const sendMock = vi.fn((_msg: unknown) => Promise.resolve({}));
    const mockChannel = createWritableTextChannel("welcome", sendMock);
    const guild = createTestGuild({
      id: "456",
      memberCount: 50,
      fetchChannels: () => {
        const channelMap = new Map();
        channelMap.set("channel1", { type: ChannelType.GuildVoice });
        channelMap.set("channel2", mockChannel);
        return Promise.resolve(channelMap);
      },
    });

    await handleGuildCreate(guild);

    expect(sendMock).toHaveBeenCalledTimes(1);
    const content = getSentContent(sendMock);
    expect(content).toContain("Thanks for adding Scout");
    expect(content).toContain("/help");
  });

  it("should handle case when no suitable channel found", async () => {
    const guild = createTestGuild({
      id: "789",
      memberCount: 25,
      fetchChannels: () => {
        const channelMap = new Map();
        channelMap.set(
          "channel1",
          mockTextChannel({
            type: ChannelType.GuildText,
            permissionsFor: vi.fn(() => ({
              has: vi.fn(() => false), // No permissions
            })),
          }),
        );
        return Promise.resolve(channelMap);
      },
    });

    // Should not throw error, just log warning
    await expect(handleGuildCreate(guild)).resolves.toBeUndefined();
  });

  it("does nothing when the guild is unavailable (Discord outage replay)", async () => {
    const sendMock = vi.fn((_msg: unknown) => Promise.resolve({}));
    const guild = createTestGuild({
      name: "Long-standing Server",
      id: "202",
      available: false,
      systemChannel: createWritableTextChannel("general", sendMock),
    });

    await expect(handleGuildCreate(guild)).resolves.toBeUndefined();
    // Re-welcoming a server that has had Scout for months is exactly the spam
    // this guard exists to prevent.
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("should handle errors gracefully when sending message fails", async () => {
    const sendMock = vi.fn(() =>
      Promise.reject(new Error("Permission denied")),
    );
    const guild = createTestGuild({
      id: "101",
      memberCount: 75,
      systemChannel: createWritableTextChannel("general", sendMock),
    });

    // Should not throw error, just log it
    await expect(handleGuildCreate(guild)).resolves.toBeUndefined();
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});
