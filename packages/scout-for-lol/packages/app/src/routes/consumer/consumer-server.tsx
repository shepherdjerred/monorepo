import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ServerView } from "#src/components/server/server-view.tsx";
import {
  ServerGone,
  ServerLoading,
  ServerUnavailable,
} from "#src/components/server/server-shell.tsx";
import { track } from "#src/lib/analytics.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useGuildParams } from "#src/lib/routes/route-params.ts";
import { isServerGone } from "#src/lib/server/server-errors.ts";

/** One Discord server's community page. */
export function ConsumerServer() {
  const { guildId } = useGuildParams();
  const trpc = useTRPC();
  const server = useQuery(
    trpc.consumerGuild.server.queryOptions(
      { guildId },
      // Asking again cannot make a server the viewer is not in theirs.
      { retry: (count, error) => !isServerGone(error) && count < 3 },
    ),
  );
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || (!server.isSuccess && !server.isError)) return;
    opened.current = true;
    track("server_page_opened", {
      outcome: server.isSuccess ? "succeeded" : "failed",
    });
  }, [server.isError, server.isSuccess]);

  // Scope is re-resolved on every read: `strict` drops the retained page when a
  // refresh fails, so a server page never outlives the access behind it.
  const loaded = Loaded.strict(Loaded.fromQuery(server, ["server"]));
  if (loaded.status === "loading") return <ServerLoading />;
  if (loaded.status === "error") {
    return isServerGone(server.error) ? (
      <ServerGone />
    ) : (
      <ServerUnavailable onRetry={() => void server.refetch()} />
    );
  }
  return <ServerView page={loaded.data} />;
}
