import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { ServerCompetition } from "#src/components/server/server-competition.tsx";
import { ServerDoor } from "#src/components/server/server-hero.tsx";
import { ServerView } from "#src/components/server/server-view.tsx";
import {
  ServerGone,
  ServerLoading,
  ServerShell,
  ServerUnavailable,
} from "#src/components/server/server-shell.tsx";
import { useMyServers } from "#src/hooks/use-my-servers.ts";
import { track } from "#src/lib/analytics.ts";
import { retryRead } from "#src/lib/query/retry-read.ts";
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
      { retry: retryRead(3) },
    ),
  );
  const myServers = useMyServers();
  const mine = myServers.servers.find((candidate) => candidate.id === guildId);
  const links = mine?.links ?? [];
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
    if (!isServerGone(server.error)) {
      return (
        <ServerUnavailable
          onRetry={() => void server.refetch()}
          links={links}
        />
      );
    }
    // No community page, but still a server this person can manage, or one that
    // runs a feature they can open.
    if (mine !== undefined && links.length > 0) {
      return (
        <ServerShell>
          <ServerDoor name={mine.name} links={links} />
        </ServerShell>
      );
    }
    return myServers.loading ? <ServerLoading /> : <ServerGone />;
  }
  return (
    <ServerView
      page={loaded.data}
      links={links}
      competition={<ServerCompetition guildId={guildId} />}
    />
  );
}
