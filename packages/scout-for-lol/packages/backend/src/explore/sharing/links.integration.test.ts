import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { resetConfigurationForTests } from "#src/configuration.ts";
import { redactExploreCopies } from "#src/explore/inspection/erasure-redaction.ts";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import {
  testAccountId,
  testGuildId,
  testScoutUserId,
} from "#src/testing/test-ids.ts";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";

/** Chats with LP in them, through every way a share link is made or read. */

const GUILD = testGuildId("818181");
const OWNER = testAccountId("900000081");
const trpc = await createOfflineTrpcHarness("share-link-withheld");
const { prisma } = trpc;
const { loadSharedExploreTranscript } = await import("#src/explore/store.ts");

const LP_QUERY = "SELECT SUM(LP_Change) AS lp FROM match_participants";
const PLAIN_QUERY = "SELECT COUNT(*) AS games FROM match_participants";
const REFUSED = "This chat includes LP results, so it can't be shared by link.";
const OMITTED = { kind: "omitted", reason: "turn_limit", byteLength: 9 };

type Call = Record<string, unknown> & { toolCallId: string };

/** A call as it is stored, with its query where that tool keeps it. */
function call(input: {
  tool: "run_report_query" | "materialize_query_dataset";
  query: string;
  status?: string;
}): Call {
  const { tool, query, status = "succeeded" } = input;
  return {
    toolCallId: `call-${tool}`,
    toolName: tool,
    message: "Done.",
    status,
    durationMs: 1,
    details:
      tool === "run_report_query"
        ? {
            kind: "execution",
            queryText: query,
            ok: status === "succeeded",
            rowsReturned: 1,
            rowsScanned: 1,
            renderKind: "TABLE",
          }
        : null,
    rawInput: {
      kind: "value",
      value: { name: "games", queryText: query, servers: null },
      byteLength: 9,
    },
    rawOutput: null,
  };
}

async function startChat(calls: readonly object[]): Promise<string> {
  const chat = await prisma.exploreConversation.create({
    data: { userId: testScoutUserId(OWNER), title: "A chat" },
  });
  const answer = await addAnswer(chat.id, calls);
  await prisma.exploreConversation.update({
    where: { id: chat.id },
    data: { currentLeafId: answer },
  });
  return chat.id;
}

async function addAnswer(
  conversationId: string,
  calls: readonly object[],
  queryText: string | null = null,
): Promise<string> {
  const { id } = await prisma.exploreMessage.create({
    data: {
      conversationId,
      role: "assistant",
      content: "An answer.",
      queryText,
      trace: JSON.stringify(calls),
    },
  });
  return id;
}

async function recordInput(conversationId: string, query: string) {
  await prisma.exploreToolPayload.create({
    data: {
      conversationId,
      runId: crypto.randomUUID(),
      toolCallId: "call-materialize_query_dataset",
      toolName: "materialize_query_dataset",
      direction: "input",
      payload: JSON.stringify({ name: "games", queryText: query }),
    },
  });
}

const share = async (conversationId: string) =>
  await trpc.authedCaller(OWNER).explore.share({ conversationId });

const erase = async () => await redactExploreCopies(prisma, ["Bob#NA1"]);

/** A shared chat: an answer about Bob, then one that doesn't name him. */
async function sharedChatAboutBob(query: string): Promise<string> {
  const chat = await startChat([]);
  const { shareToken } = await share(chat);
  await recordInput(chat, query);
  const about = await addAnswer(
    chat,
    [call({ tool: "materialize_query_dataset", query })],
    query,
  );
  await prisma.exploreMessage.update({
    where: { id: about },
    data: { content: "Bob#NA1 gained 10 LP and Mira 25." },
  });
  await addAnswer(chat, []);
  return shareToken;
}

beforeEach(async () => {
  Bun.env["EXPLORE_GUILD_ALLOWLIST"] = GUILD;
  resetConfigurationForTests();
  trpc.setMembership([{ guildId: GUILD, asAdmin: false }]);
  await prisma.exploreConversation.deleteMany();
  await storeTestUser(prisma, OWNER, "owner");
});

afterAll(async () => {
  delete Bun.env["EXPLORE_GUILD_ALLOWLIST"];
  resetConfigurationForTests();
  await prisma.$disconnect();
});

describe("a chat with LP results", () => {
  test.each(["run_report_query", "materialize_query_dataset"] as const)(
    "cannot be shared after %s read LP",
    async (tool) => {
      const chat = await startChat([call({ tool, query: LP_QUERY })]);
      await expect(share(chat)).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: REFUSED,
      });
      const stored = await prisma.exploreConversation.findUniqueOrThrow({
        where: { id: chat },
      });
      expect(stored.shareToken).toBeNull();
    },
  );

  test("closes a link made before LP was asked about, for every read", async () => {
    const first = call({ tool: "run_report_query", query: PLAIN_QUERY });
    const chat = await startChat([first]);
    const { shareToken } = await share(chat);
    const read = async () =>
      await trpc.anonCaller().explore.toolPayload({
        conversationId: chat,
        toolCallId: first.toolCallId,
        direction: "output",
        shareToken,
      });
    expect(
      await loadSharedExploreTranscript(prisma, shareToken),
    ).not.toBeNull();
    expect(await read()).toBeNull();

    // On another branch than the one the link shows.
    await addAnswer(chat, [
      call({ tool: "materialize_query_dataset", query: LP_QUERY }),
    ]);
    expect(await loadSharedExploreTranscript(prisma, shareToken)).toBeNull();
    await expect(read()).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("is found by the query its answer rests on", async () => {
    const chat = await startChat([]);
    await addAnswer(chat, [], LP_QUERY);
    await expect(share(chat)).rejects.toThrow(REFUSED);
  });
});

describe("a query too large for the transcript", () => {
  const omitted = {
    ...call({ tool: "materialize_query_dataset", query: "" }),
    rawInput: OMITTED,
  };

  test("is read from its own record", async () => {
    const lp = await startChat([omitted]);
    await recordInput(lp, LP_QUERY);
    await expect(share(lp)).rejects.toThrow(REFUSED);

    const plain = await startChat([omitted]);
    await recordInput(plain, PLAIN_QUERY);
    await expect(share(plain)).resolves.toMatchObject({
      shareToken: expect.any(String),
    });
  });

  test("is refused when that record is gone", async () => {
    await expect(share(await startChat([omitted]))).rejects.toThrow(REFUSED);
  });
});

describe("a chat with an answer emptied by an erasure", () => {
  test("stays closed when that answer used LP", async () => {
    const shareToken = await sharedChatAboutBob(LP_QUERY);
    expect(await loadSharedExploreTranscript(prisma, shareToken)).toBeNull();
    expect(await erase()).toMatchObject({ messages: 1, toolPayloads: 0 });
    expect(await loadSharedExploreTranscript(prisma, shareToken)).toBeNull();
  });

  test("stays closed when the erasure took its query too", async () => {
    const shareToken = await sharedChatAboutBob(
      `${LP_QUERY} WHERE player = player('Bob#NA1')`,
    );
    expect(await erase()).toMatchObject({ messages: 1, toolPayloads: 1 });
    expect(await loadSharedExploreTranscript(prisma, shareToken)).toBeNull();
  });

  test("stays open when nothing used LP", async () => {
    const shareToken = await sharedChatAboutBob(PLAIN_QUERY);
    await erase();
    expect(
      await loadSharedExploreTranscript(prisma, shareToken),
    ).not.toBeNull();
  });
});

describe("every other chat can still be shared", () => {
  test.each([
    [
      "no LP in its query",
      call({ tool: "run_report_query", query: PLAIN_QUERY }),
    ],
    [
      "an LP query that was refused",
      call({ tool: "run_report_query", query: LP_QUERY, status: "failed" }),
    ],
    [
      "a call from before queries were recorded",
      { toolName: "run_report_query", message: "Got results.", ok: true },
    ],
    [
      "competition standings",
      {
        toolCallId: "standings",
        toolName: "get_competition_standings",
        message: "Done.",
        status: "succeeded",
        durationMs: 1,
        details: null,
        rawInput: null,
        rawOutput: null,
      },
    ],
  ])("%s", async (_name, entry) => {
    const { shareToken } = await share(await startChat([entry]));
    expect(
      await loadSharedExploreTranscript(prisma, shareToken),
    ).not.toBeNull();
  });
});
