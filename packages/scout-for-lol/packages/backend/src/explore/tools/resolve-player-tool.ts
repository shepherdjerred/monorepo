import { prisma } from "#src/database/index.ts";
import { MULTI_GUILD_SERVER_ORDER } from "#src/database/tenancy/prisma.ts";
import type { ExploreAgentParams } from "#src/explore/analysis/agent-types.ts";
import {
  queryServersSchema,
  resolveTurnScope,
} from "#src/explore/tools/server-scope.ts";
import type { ToolTracker } from "#src/reports/ai/scoutql-tools.ts";
import { resolvePlayerIdentities } from "#src/reports/identity.ts";
import { quoteScoutQlString } from "@scout-for-lol/data/model/scoutql/editor/format-expr.ts";
import { tool } from "ai";
import { z } from "zod";

/**
 * Who a name means, before a query is spent on it.
 *
 * `player('…')` resolves the same way at execution, so this is not required
 * for correctness — it exists so the agent can disambiguate a name that
 * matches two people, and can tell the reader which accounts an answer
 * folded together. Its output deliberately carries PUUIDs for the model's
 * own reasoning only; they never reach query text, which is what the
 * `player('…')` call form is for.
 */
export function createResolvePlayerTool(options: {
  params: ExploreAgentParams;
  authorizedProfileUrls?: Set<string> | undefined;
  track: ToolTracker;
}) {
  const { params, authorizedProfileUrls, track } = options;
  return tool({
    description:
      "Find out who a name refers to before querying: accepts a Scout alias, a Riot ID, or a game name, and returns each matching person with every account and past Riot ID they have used. Use the returned displayName inside player('…'). Pass the same servers the query will use, so a server nickname resolves where it will run.",
    inputSchema: z
      .object({
        query: z.string().min(1).max(100),
        servers: queryServersSchema(params.pool),
      })
      .strict(),
    outputSchema: z
      .object({
        candidates: z.array(
          z.object({
            displayName: z.string(),
            riotIds: z.array(z.string()),
            accounts: z.number(),
            games: z.number(),
            firstSeen: z.string(),
            lastSeen: z.string(),
            matchedBy: z.enum(["alias", "riot_id"]),
            profileUrl: z.string().nullable(),
          }),
        ),
        message: z.string(),
      })
      .strict(),
    execute: (inputData) =>
      track("resolve_player", async () => {
        const turn = resolveTurnScope(inputData.servers, params);
        if (!turn.ok) {
          return { candidates: [], message: turn.message };
        }
        const { scope } = turn;
        const named = await resolvePlayerIdentities({
          query: inputData.query,
          guildIds: turn.guildIds,
          match: "fuzzy",
          abortSignal: params.abortSignal,
          population: turn.population,
        });
        // The query will read only their own accounts, so nobody else is an
        // answer to who the name means.
        const found =
          scope.kind === "accounts"
            ? named.filter((identity) =>
                scope.accounts.some(({ puuid }) =>
                  identity.puuids.includes(puuid),
                ),
              )
            : named;
        const candidates = await Promise.all(
          found.map(async (identity) => {
            const profile = await prisma.player.findFirst({
              where: {
                serverId: { in: turn.guildIds },
                accounts: { some: { puuid: { in: identity.puuids } } },
              },
              select: { id: true },
              orderBy: MULTI_GUILD_SERVER_ORDER,
            });
            const profileUrl =
              profile === null ? null : `/app/players/${profile.id.toString()}`;
            if (profileUrl !== null) authorizedProfileUrls?.add(profileUrl);
            return {
              displayName: identity.displayName,
              riotIds: identity.riotIds,
              accounts: identity.puuids.length,
              games: identity.games,
              firstSeen: identity.firstSeen,
              lastSeen: identity.lastSeen,
              matchedBy: identity.matchedBy,
              profileUrl,
            };
          }),
        );
        const isMultiName =
          found.length > 1 &&
          found.every((identity) => identity.multiNameMatch === true);
        return {
          candidates,
          message:
            found.length === 0
              ? `No player matches "${inputData.query}". Say the data does not cover them rather than guessing at a similar name.`
              : found.length === 1
                ? `One match. Use player(${quoteScoutQlString(found[0]?.displayName ?? inputData.query)}) in the query.`
                : isMultiName
                  ? `${found.length.toString()} tracked players matched from "${inputData.query}": ${found.map((identity) => `player(${quoteScoutQlString(identity.displayName)})`).join(", ")}. Use each player('…') separately in the query.`
                  : `${found.length.toString()} people match. Do not query yet: list the candidates with their Riot IDs, games and last-played dates, and offer up to three (most games first) as followUps repeating the user's question with the candidate's full Riot ID, so picking one resolves the name in this conversation.`,
        };
      }),
  });
}
