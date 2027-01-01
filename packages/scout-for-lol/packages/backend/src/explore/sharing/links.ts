import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { ExploreTraceEntry } from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { ERASURE_REDACTION_NOTICE } from "#src/explore/inspection/erasure-redaction.ts";
import { toTrace, type MessageRow } from "#src/explore/store-mappers.ts";
import { LP_CHANGE_COLUMN } from "#src/reports/duckdb/column-map.ts";

/**
 * Chats that a public share link must not show.
 *
 * LP changes are for people in the same server, and a share link is public. An
 * answer states its numbers in its own words, so the whole chat is withheld
 * rather than one result in it.
 */

/** A tool call's query: its text, or why there is none. */
type RecordedQuery =
  | { kind: "text"; text: string }
  /** Recorded, but it cannot be read back. */
  | { kind: "unreadable" }
  /** From before Scout recorded what a tool was asked. */
  | { kind: "not-recorded" };

const mayReadLp = (query: RecordedQuery): boolean =>
  query.kind === "unreadable" || (query.kind === "text" && namesLp(query.text));

/**
 * The tools whose results keep a chat off share links, and for which calls.
 * One line each; `() => true` withholds every result of a tool. Empty the list
 * to let every chat be shared.
 */
const WITHHELD_RESULTS: ReadonlyMap<string, (query: RecordedQuery) => boolean> =
  new Map([
    ["run_report_query", mayReadLp],
    ["materialize_query_dataset", mayReadLp],
  ]);

/** What the owner sees when they try to share such a chat. */
export const SHARE_WITHHELD_MESSAGE =
  "This chat includes LP results, so it can't be shared by link.";

type PayloadClient = Pick<ExtendedPrismaClient, "exploreToolPayload">;
type Chat = {
  id: string;
  messages: readonly Pick<MessageRow, "content" | "queryText" | "trace">[];
};

/** A query has to name the column to read it, in any case. */
function namesLp(queryText: string): boolean {
  return queryText.toLowerCase().includes(LP_CHANGE_COLUMN);
}

const QueryInputSchema = z.object({ queryText: z.string() });

function queryIn(input: unknown): RecordedQuery {
  const parsed = QueryInputSchema.safeParse(input);
  return parsed.success
    ? { kind: "text", text: parsed.data.queryText }
    : { kind: "unreadable" };
}

async function recordedQuery(
  prisma: PayloadClient,
  conversationId: string,
  entry: ExploreTraceEntry,
): Promise<RecordedQuery> {
  const { details, rawInput, toolCallId } = entry;
  if (details !== null && "queryText" in details) return queryIn(details);
  if (rawInput === null) return { kind: "not-recorded" };
  if (rawInput.kind === "value") return queryIn(rawInput.value);
  // Too large for the transcript, so it is only in its own row.
  const payload = await prisma.exploreToolPayload.findUnique({
    where: {
      conversationId_toolCallId_direction: {
        conversationId,
        toolCallId,
        direction: "input",
      },
    },
  });
  if (payload === null) return { kind: "unreadable" };
  const input: unknown = JSON.parse(payload.payload);
  return queryIn(input);
}

/**
 * The recorded queries that no answer in the chat accounts for. Erasing a
 * player empties each answer that named them, but later answers can still
 * state the LP it found.
 */
async function queriesOfErasedAnswers(
  prisma: PayloadClient,
  chat: Chat,
  knownCalls: readonly string[],
) {
  if (!chat.messages.some((row) => row.content === ERASURE_REDACTION_NOTICE)) {
    return [];
  }
  const inputs = await prisma.exploreToolPayload.findMany({
    where: {
      conversationId: chat.id,
      direction: "input",
      toolName: { in: [...WITHHELD_RESULTS.keys()] },
      toolCallId: { notIn: [...knownCalls] },
    },
  });
  return inputs.map(({ toolName, payload }) => {
    const input: unknown = JSON.parse(payload);
    return { toolName, query: queryIn(input) };
  });
}

/**
 * Whether share links must not show this chat. Every branch counts, and it is
 * asked on every read: the LP question may come after the link was made.
 */
export async function isWithheld(
  prisma: PayloadClient,
  chat: Chat,
): Promise<boolean> {
  const knownCalls: string[] = [];
  for (const message of chat.messages) {
    if (message.queryText !== null && namesLp(message.queryText)) return true;
    for (const entry of toTrace(message)) {
      knownCalls.push(entry.toolCallId);
      const withheld = WITHHELD_RESULTS.get(entry.toolName);
      // A failed call returned no results to show.
      if (withheld === undefined || entry.status === "failed") continue;
      if (withheld(await recordedQuery(prisma, chat.id, entry))) return true;
    }
  }
  const erased = await queriesOfErasedAnswers(prisma, chat, knownCalls);
  return erased.some(
    ({ toolName, query }) => WITHHELD_RESULTS.get(toolName)?.(query) === true,
  );
}

/** Refuse to make a link that could not be opened. */
export async function assertShareable(
  prisma: PayloadClient,
  chat: Chat,
): Promise<void> {
  if (await isWithheld(prisma, chat)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: SHARE_WITHHELD_MESSAGE,
    });
  }
}
