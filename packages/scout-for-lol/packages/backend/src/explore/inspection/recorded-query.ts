import { z } from "zod";
import {
  QueryOwnAccountsSchema,
  QueryServersSchema,
} from "#src/explore/tools/server-scope.ts";
import { ScoutQlQueryToolInputSchema } from "#src/reports/ai/scoutql-tools.ts";

/**
 * Explore's run_report_query input: the shared query input plus the servers
 * it reads. The servers are accepted but never recorded: traces are served
 * to share-link holders, and which servers a user is in stays private, as
 * the turn's own server list does.
 */
export const ExploreRunQueryInputSchema = ScoutQlQueryToolInputSchema.extend({
  // Optional here, though the tool requires it: traces recorded before the
  // field existed must still inspect.
  servers: z.union([QueryServersSchema, QueryOwnAccountsSchema]).optional(),
});

/**
 * What a trace records of a query: its text, and which kind of scope it
 * read — never which servers. The kind is what grading and debugging need:
 * whether an answer covered every match or only a server's tracked players.
 */
export function recordedQueryInput(input: unknown): {
  queryText: string;
  scope:
    | "global"
    | "own accounts"
    | "one server"
    | "several servers"
    | "all servers";
} {
  const parsed = ExploreRunQueryInputSchema.parse(input);
  const servers = parsed.servers;
  return {
    queryText: parsed.queryText,
    scope:
      servers === null || servers === undefined
        ? "global"
        : servers === "my_accounts"
          ? "own accounts"
          : servers === "all_my_servers"
            ? "all servers"
            : servers.length === 1
              ? "one server"
              : "several servers",
  };
}
