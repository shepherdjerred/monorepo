import { expect, test, vi } from "vitest";
import { supportReplyText } from "#src/discord/utils/feedback.ts";
import { drainApprovedScoutReply } from "./approved-reply.ts";

const requester = "discord:100000000000000099";
const work = {
  id: "70dc091b-6bac-4a9d-a484-b43f6fe3102f",
  attemptId: "b2725734-f7eb-44aa-ba31-f81f804b14ff",
  requesterId: requester,
  conversationId: requester,
  body: "Thanks for the report.",
};
const ids = { id: work.id, attemptId: work.attemptId };
const check = async () => "ready" as const;

test("long approved replies use the private history link", () => {
  const body = "a".repeat(1601);
  expect(supportReplyText("A reply")).toContain("A reply");
  const long = supportReplyText(body);
  expect(long).toContain("/app/feedback");
  expect(long).not.toContain(body);
});

test("each execution takes a fresh claim and retries only the same Support receipt", async () => {
  const claim = vi.fn().mockResolvedValueOnce(work).mockResolvedValueOnce(null);
  const settle = vi
    .fn()
    .mockRejectedValueOnce(new Error("receipt disconnected"))
    .mockResolvedValueOnce(undefined);
  const accepted = {
    state: "delivered",
    externalReceipt:
      "https://discord.com/channels/@me/100000000000000011/100000000000000022",
  } as const;
  const send = vi.fn(async () => accepted);

  await drainApprovedScoutReply({ claim, check, settle }, send);
  await drainApprovedScoutReply({ claim, check, settle }, send);

  expect(claim.mock.calls).toHaveLength(2);
  expect(claim.mock.calls[0]).not.toEqual(claim.mock.calls[1]);
  expect(send).toHaveBeenCalledExactlyOnceWith(
    "100000000000000099",
    work,
    check,
  );
  expect(settle.mock.calls).toEqual([
    [{ ...ids, ...accepted }],
    [{ ...ids, ...accepted }],
  ]);
});

test.each([
  { ...work, conversationId: "discord:100000000000000123" },
  { ...work, requesterId: "github:100000000000000099" },
  { ...work, id: "not-a-delivery-uuid" },
])(
  "rejects an invalid destination or receipt before reaching Discord",
  async (invalid) => {
    const claim = vi.fn(async () => invalid);
    const settle = vi.fn();
    const send = vi.fn(async () => ({ state: "failed" as const }));
    await drainApprovedScoutReply({ claim, check, settle }, send);
    expect(send).not.toHaveBeenCalled();
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      id: invalid.id,
      attemptId: invalid.attemptId,
      state: "failed",
    });
  },
);

test("a possible send without confirmation settles unknown", async () => {
  const claim = vi.fn(async () => work);
  const settle = vi.fn();
  const send = vi.fn(async () => {
    throw new Error("possible send");
  });
  await drainApprovedScoutReply({ claim, check, settle }, send);
  expect(send).toHaveBeenCalledOnce();
  expect(settle).toHaveBeenCalledExactlyOnceWith({ ...ids, state: "unknown" });
});
