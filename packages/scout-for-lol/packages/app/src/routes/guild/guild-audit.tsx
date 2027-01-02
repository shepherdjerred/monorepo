import { Loaded } from "@shepherdjerred/loaded";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { HistoryView } from "#src/components/manage-server/history/history-view.tsx";
import { useDiscordNames } from "#src/hooks/use-discord-names.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { useViewerDiscordId } from "#src/hooks/servers/use-viewer-discord-id.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useGuildParams } from "#src/lib/routes/route-params.ts";
import { z } from "zod";

const TargetSchema = z.object({ targetUserId: z.string() });

export function GuildAudit() {
  const { guildId } = useGuildParams();
  const trpc = useTRPC();
  const viewerId = useViewerDiscordId();
  const { perms } = usePermissions(guildId);
  const query = useInfiniteQuery(
    trpc.subscription.listAuditLog.infiniteQueryOptions(
      { guildId, limit: 50 },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );
  const channels = useQuery(
    trpc.guild.listChannels.queryOptions(
      { guildId },
      { enabled: perms.can("channels", "read") },
    ),
  );
  const auditValue = Loaded.fromQuery(query, ["guild.audit"]);
  const entries = query.data?.pages.flatMap((page) => page.items) ?? [];
  // Actors and the people they changed aren't necessarily stored players, so
  // their names are resolved in one batch.
  const names = useDiscordNames(
    entries.flatMap((entry) => {
      const target = TargetSchema.safeParse(entry.payload);
      return target.success
        ? [entry.actorDiscordId, target.data.targetUserId]
        : [entry.actorDiscordId];
    }),
  );

  if (query.data === undefined) {
    return query.isError ? (
      <FriendlyPageUnavailable
        id="history-unavailable"
        title="History didn’t load"
        lead="Nothing was changed."
        onRetry={() => void query.refetch()}
      />
    ) : (
      <FriendlyPageLoading />
    );
  }

  return (
    <>
      <StaleState
        errors={auditValue.status === "degraded" ? auditValue.errors : []}
      />
      <HistoryView
        guildId={guildId}
        entries={entries}
        viewerId={viewerId}
        channel={(id) => {
          const found = channels.data?.find((channel) => channel.id === id);
          return found === undefined ? undefined : `#${found.name}`;
        }}
        person={(id) => names.resolve(id)?.displayName}
        more={
          query.hasNextPage
            ? {
                pending: query.isFetchingNextPage,
                load: () => void query.fetchNextPage(),
              }
            : undefined
        }
      />
    </>
  );
}
