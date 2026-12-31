import { parseArgs } from "node:util";
import { daemonRequest } from "#lib/discord/client.ts";
import { parseIdentityTarget } from "#lib/discord/identity.ts";
import {
  DmsResponseSchema,
  SavedResponseSchema,
  SearchRequestSchema,
  SearchResponseSchema,
} from "#lib/discord/ipc.ts";
import { renderDms, renderMessages, renderSaved } from "#lib/discord/render.ts";

const SEARCH_USAGE =
  "Usage: toolkit discord search <text…> (--guild <id> [--channel <id>] | --dm <channelId>) [--author <id>] [-n 1..25] [--as storm|me|bot|user] [--json]";

function parseLimit(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("-n must be a positive whole number");
  }
  return limit;
}

export async function handleSearchArgs(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
      as: { type: "string" },
      guild: { type: "string" },
      channel: { type: "string" },
      dm: { type: "string" },
      author: { type: "string" },
      n: { type: "string", short: "n" },
    },
    allowPositionals: true,
  });
  const target = parseIdentityTarget(values.as);
  const request = SearchRequestSchema.safeParse({
    content: positionals.join(" "),
    guildId: values.guild,
    channelId: values.channel,
    dmChannelId: values.dm,
    authorId: values.author,
    limit: parseLimit(values.n, 10),
    as: target.as,
  });
  if (!request.success) {
    const reason = request.error.issues
      .map((issue) => issue.message)
      .join("; ");
    throw new Error(`${reason}\n${SEARCH_USAGE}`);
  }
  const result = await daemonRequest(
    SearchResponseSchema,
    "/search",
    request.data,
    target.identity,
  );
  console.log(
    values.json
      ? JSON.stringify(result, null, 2)
      : `${String(result.totalResults)} match(es)\n${renderMessages(result.messages)}`,
  );
}

function parseListArgs(args: string[], fallbackLimit: number) {
  const { values } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
      as: { type: "string" },
      n: { type: "string", short: "n" },
    },
  });
  return {
    json: values.json,
    limit: parseLimit(values.n, fallbackLimit),
    identity: parseIdentityTarget(values.as).identity,
  };
}

export async function handleDmsArgs(args: string[]): Promise<void> {
  const { json, limit, identity } = parseListArgs(args, 50);
  const result = await daemonRequest(
    DmsResponseSchema,
    "/dms",
    undefined,
    identity,
  );
  const dms = result.dms.slice(0, limit);
  console.log(json ? JSON.stringify(dms, null, 2) : renderDms(dms));
}

export async function handleSavedArgs(args: string[]): Promise<void> {
  const { json, limit, identity } = parseListArgs(args, 20);
  const result = await daemonRequest(
    SavedResponseSchema,
    "/saved",
    undefined,
    identity,
  );
  const saved = result.saved.slice(0, limit);
  console.log(json ? JSON.stringify(saved, null, 2) : renderSaved(saved));
}
