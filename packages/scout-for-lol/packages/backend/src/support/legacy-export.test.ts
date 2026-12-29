import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import { expect, test, vi } from "vitest";
import {
  reportLegacySupportMigration,
  type LegacySupportReader,
} from "./legacy-export.ts";

const createdAt = new Date("2026-12-12T09:30:00Z");
const discordId = DiscordAccountIdSchema.parse("100000000000000001");

async function empty() {
  return { records: [], nextCursor: null };
}

function emptyReader(): LegacySupportReader {
  return {
    conversations: empty,
    messages: empty,
    attachments: empty,
    jobs: empty,
    throttles: empty,
  };
}

test("reconciles paged legacy metadata without exposing row identifiers", async () => {
  const reader: LegacySupportReader = {
    ...emptyReader(),
    conversations: async () => ({
      records: [
        {
          id: "fixture-restricted",
          discordId,
          status: "RESOLVED",
          category: null,
          muted: true,
          lastMessageAt: createdAt,
          userReadAt: null,
          userReadMessageId: 0,
          createdAt,
          visibility: "requester-and-operator",
          muteOnly: true,
        },
      ],
      nextCursor: null,
    }),
    messages: vi.fn<LegacySupportReader["messages"]>(async ({ after }) => {
      const common = {
        discordId,
        authorDiscordId: null,
        discordMessageId: null,
        discordChannelId: null,
        submissionId: null,
        createdAt,
        visibility: "requester-and-operator",
      } as const;
      if (after === null) {
        return {
          records: [
            {
              ...common,
              id: 101,
              conversationId: null,
              source: "WEB",
              direction: "INBOUND",
              readAt: createdAt,
              deliveryStatus: null,
              deliveryCompletedAt: null,
            },
          ],
          nextCursor: 101,
        };
      }
      return {
        records: [
          {
            ...common,
            id: 105,
            conversationId: "fixture-conversation",
            source: "DISCORD_DM",
            direction: "OUTBOUND",
            readAt: null,
            deliveryStatus: "DM_DISABLED",
            deliveryCompletedAt: createdAt,
          },
        ],
        nextCursor: null,
      };
    }),
    attachments: async () => ({
      records: [
        {
          id: "fixture-screenshot",
          feedbackId: 105,
          conversationId: "fixture-conversation",
          status: "STORED",
          size: 98_377,
          contentType: "image/webp",
          visibility: "requester-and-operator",
          createdAt,
        },
      ],
      nextCursor: null,
    }),
    jobs: async () => ({
      records: [
        {
          id: "delete:fixture-screenshot-removed",
          kind: "DELETE_OBJECT",
          status: "UNKNOWN",
          conversationId: null,
          attachmentId: null,
          feedbackId: null,
          createdAt,
          updatedAt: createdAt,
          attempts: 1,
          visibility: "operator-only",
          deletionMarker: true,
        },
      ],
      nextCursor: null,
    }),
    throttles: async () => ({
      records: [
        {
          discordId,
          inboundAt: [createdAt],
          uploadAt: [],
          lastAlertAt: createdAt,
          lastReceiptAt: null,
          lastFailureNoticeAt: null,
        },
      ],
      nextCursor: null,
    }),
  };
  const report = await reportLegacySupportMigration(reader, 1);
  expect(reader.messages).toHaveBeenNthCalledWith(1, {
    after: null,
    pageSize: 1,
  });
  expect(reader.messages).toHaveBeenNthCalledWith(2, {
    after: 101,
    pageSize: 1,
  });
  expect(report).toEqual({
    conversations: { total: 1, muted: 1, muteOnly: 1 },
    messages: { inbound: 1, outbound: 1, unassigned: 1, read: 1 },
    attachments: { attached: 1, unsubmitted: 0, stored: 1, bytes: 98_377 },
    jobs: {
      total: 1,
      queued: 0,
      sending: 0,
      unknown: 1,
      detached: 1,
      deletionMarkers: 1,
      pendingDeletion: 1,
    },
    senderThrottles: 1,
  });
  expect(JSON.stringify(report)).not.toContain("fixture-");
  expect(JSON.stringify(report)).not.toContain(discordId);
});

test("fails a scan whose source claims more records without returning a page", async () => {
  const reader: LegacySupportReader = {
    ...emptyReader(),
    messages: async () => ({ records: [], nextCursor: 101 }),
  };
  await expect(reportLegacySupportMigration(reader)).rejects.toThrow(
    "did not advance",
  );
});
