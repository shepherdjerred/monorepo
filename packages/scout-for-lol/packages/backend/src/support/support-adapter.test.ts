import { DiscordAccountIdSchema } from "@scout-for-lol/domain/identity/discord.ts";
import {
  AdapterCaseSchema,
  DeliveryClaimSchema,
  DeliveryUpdateSchema,
  InboundSchema,
  RequesterHistorySchema,
} from "@shepherdjerred/support/contract";
import { expect, test } from "vitest";
import { z } from "zod";
import { createScoutSupportAdapter } from "./support-adapter.ts";

const scoutPlayer = {
  discordId: DiscordAccountIdSchema.parse("111111111111111111"),
  username: "Kai",
};
const requesterId = "discord:" + scoutPlayer.discordId;
const receipt = { id: "SUP-429", revision: 1 };
const submissionId = "12345678-1234-4123-8123-123456789123";
const BatchSchema = z.object({ "0": z.unknown() });

const reply = (data: unknown) => Response.json([{ result: { data } }]);

function fixture(respond: (path: string) => Response) {
  const requests: { path: string; auth: string | null; data: unknown }[] = [];
  const adapter = createScoutSupportAdapter({
    environment: "beta",
    url: "https://support.test",
    tokens: { "scout-discord": "dm-test-token", "scout-web": "web-test-token" },
    async fetch(input, init) {
      const request =
        input instanceof Request
          ? new Request(input, init)
          : new Request(input.toString(), init);
      const { searchParams, pathname } = new URL(request.url);
      const query = searchParams.get("input");
      const payload: unknown =
        query === null ? await request.json() : JSON.parse(query);
      requests.push({
        path: pathname,
        auth: request.headers.get("authorization"),
        data: BatchSchema.parse(payload)["0"],
      });
      expect(request.redirect).toBe("error");
      return respond(pathname);
    },
  });
  return { adapter, requests };
}

test("maps web submissions, Discord DMs and Discord forms to authenticated Scout cases", async () => {
  const { adapter, requests } = fixture(() => reply(receipt));
  const base = {
    requester: scoutPlayer,
    body: "Can I route ARAM recaps?",
  } as const;
  const dm = {
    ...base,
    source: { type: "dm", id: "222222222222222222" },
  } as const;
  const web = {
    ...base,
    source: { type: "web", id: submissionId },
    caseId: "SUP-429",
  } as const;
  await expect(adapter.ingest(dm)).resolves.toEqual(receipt);
  await adapter.ingest(dm);
  await adapter.ingest({ ...dm, source: { ...dm.source, type: "modal" } });
  await adapter.ingest(web);
  expect(requests.map(({ path }) => path)).toEqual(
    Array.from({ length: 4 }, () => "/trpc/adapters.ingest"),
  );
  expect(requests.map(({ auth }) => auth)).toEqual([
    "Bearer dm-test-token",
    "Bearer dm-test-token",
    "Bearer dm-test-token",
    "Bearer web-test-token",
  ]);
  const [opened, retried, modal, posted] = requests.map(({ data }) =>
    InboundSchema.parse(data),
  );
  expect(opened).toEqual(retried);
  expect(opened).toMatchObject({
    requesterId,
    conversationId: requesterId,
    channel: "scout-discord",
    environment: "beta",
    eventId: "dm:" + requesterId + ":222222222222222222",
  });
  expect(modal?.eventId).toBe("modal:" + requesterId + ":222222222222222222");
  expect(posted).toMatchObject({
    requesterId,
    caseId: "SUP-429",
    channel: "scout-web",
    environment: "beta",
    eventId: "web:" + requesterId + ":" + submissionId,
  });
});

test("reads private web history and a case with the same Discord account identity", async () => {
  const history = {
    id: "SUP-429",
    state: "needs-reply",
    title: "Scout support",
    messages: [],
    createdAt: "2026-12-28T03:00:00.000Z",
    updatedAt: "2026-12-28T03:00:00.000Z",
  };
  const { adapter, requests } = fixture((path) =>
    reply(path.endsWith(".history") ? [history] : history),
  );
  await expect(adapter.history(scoutPlayer.discordId)).resolves.toEqual([
    history,
  ]);
  await expect(adapter.view(scoutPlayer.discordId, "SUP-429")).resolves.toEqual(
    history,
  );
  expect(requests.map(({ auth }) => auth)).toEqual([
    "Bearer web-test-token",
    "Bearer web-test-token",
  ]);
  expect(RequesterHistorySchema.parse(requests[0]?.data)).toEqual({
    product: "scout",
    environment: "beta",
    channel: "scout-web",
    requesterId,
  });
  expect(AdapterCaseSchema.parse(requests[1]?.data)).toMatchObject({
    id: "SUP-429",
    requesterId,
  });
});

test("claims a Discord recipient and settles a failed attempt as uncertain", async () => {
  const delivery = {
    id: "e97ee019-5217-4973-bc0f-f7cbe644d3dd",
    attemptId: "1fb92792-73af-46f6-93a1-febca6d563f6",
    caseId: "SUP-429",
    body: "Try Edit filters on the channel subscription.",
    requesterId,
    conversationId: requesterId,
  };
  const { adapter, requests } = fixture((path) =>
    reply(path.endsWith(".claimDelivery") ? delivery : receipt),
  );
  const claimed = await adapter.claim(
    "scout-discord",
    "scout-gateway",
    "attempt-429",
  );
  if (claimed === null) throw new Error("Expected a delivery claim");
  expect(claimed).toMatchObject({
    discordId: scoutPlayer.discordId,
    channel: "scout-discord",
  });
  await expect(adapter.settle(claimed, "failed")).resolves.toEqual(receipt);
  expect(DeliveryClaimSchema.parse(requests[0]?.data)).toMatchObject({
    channel: "scout-discord",
    requestId: "attempt-429",
    environment: "beta",
  });
  expect(DeliveryUpdateSchema.parse(requests[1]?.data)).toMatchObject({
    channel: "scout-discord",
    id: delivery.id,
    attemptId: delivery.attemptId,
    state: "unknown",
  });
});

test("keeps remote diagnostics out of errors returned to Scout", async () => {
  const { adapter } = fixture(() =>
    Response.json(
      [
        {
          error: {
            message: "fixture private text",
            code: -32_004,
            data: { code: "NOT_FOUND", httpStatus: 404 },
          },
        },
      ],
      { status: 404 },
    ),
  );
  await expect(
    adapter.view(scoutPlayer.discordId, "SUP-429"),
  ).rejects.toMatchObject({
    code: "NOT_FOUND",
    message: "Support case or delivery not found",
    cause: undefined,
  });
});
