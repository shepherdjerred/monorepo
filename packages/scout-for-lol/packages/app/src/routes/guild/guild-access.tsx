import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
  type DiscordGuildId,
  type Permission,
} from "@scout-for-lol/data";
import {
  missingPermissionFromError,
  permissionLabel,
} from "#src/components/chrome/forbidden-panel.tsx";
import {
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import { AccessView } from "#src/components/manage-server/access/access-view.tsx";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import { useViewerDiscordId } from "#src/hooks/use-viewer-discord-id.ts";
import { useDiscordNames } from "#src/hooks/use-discord-names.ts";
import { analyticsMeta, track } from "#src/lib/analytics.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { useGuildParams } from "#src/lib/routes/route-params.ts";

/** The name to list the viewer under when Discord already gives them all. */
function useAdminName(
  guildId: DiscordGuildId,
  viewerId: string | undefined,
): string | undefined {
  const trpc = useTRPC();
  const guilds = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const isAdmin =
    guilds.data?.find((guild) => guild.id === guildId)?.isDiscordAdmin === true;
  const names = useDiscordNames(isAdmin ? [viewerId ?? null] : []);
  if (!isAdmin || viewerId === undefined) return undefined;
  return names.resolve(viewerId)?.displayName;
}

/**
 * roles.set backs both new grants and edits. A static `meta` would tag every
 * edit `access_granted`, so each call says which it was.
 */
function outcomeOf(
  event: "access_granted" | "access_updated",
  done: () => void,
) {
  return {
    onSuccess: () => {
      track(event, { outcome: "success" });
      done();
    },
    onError: () => {
      track(event, { outcome: "error" });
    },
  };
}

function errorLine(error: { message: string } | null): string | null {
  if (error === null) return null;
  const missing = missingPermissionFromError(error);
  return missing
    ? `You need "${permissionLabel(missing)}" to do that.`
    : error.message;
}

export function GuildAccess() {
  const { guildId } = useGuildParams();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { perms } = usePermissions(guildId);
  const viewerId = useViewerDiscordId();
  const adminName = useAdminName(guildId, viewerId);

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: trpc.roles.list.queryKey({ guildId }),
      }),
      queryClient.invalidateQueries({
        queryKey: trpc.guild.listManageable.pathKey(),
      }),
      queryClient.invalidateQueries({
        queryKey: trpc.guild.myPermissions.pathKey(),
      }),
    ]);
  };
  const query = useQuery(
    trpc.roles.list.queryOptions(
      { guildId },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  const membersValue = Loaded.fromQuery(query, ["roles.list"]);
  const giveMutation = useMutation(
    trpc.roles.set.mutationOptions({ onSuccess: invalidate }),
  );
  const saveMutation = useMutation(
    trpc.roles.set.mutationOptions({ onSuccess: invalidate }),
  );
  const clearMutation = useMutation(
    trpc.roles.clear.mutationOptions({
      meta: analyticsMeta("access_revoked"),
      onSuccess: invalidate,
    }),
  );

  return (
    <LoadingBlock
      values={{ members: membersValue }}
      fallback={<FriendlyPageLoading />}
      renderError={() => (
        <FriendlyPageUnavailable
          id="access-unavailable"
          title="Access didn’t load"
          lead="Nothing was changed."
          onRetry={() => void query.refetch()}
        />
      )}
    >
      {({ members }, meta) => (
        <>
          <StaleState errors={meta.errors} />
          <AccessView
            guildId={guildId}
            members={members}
            viewerId={viewerId}
            adminName={adminName}
            perms={perms}
            canGrant={perms.can("roles", "grant")}
            canRevoke={perms.can("roles", "revoke")}
            error={errorLine(
              giveMutation.error ?? saveMutation.error ?? clearMutation.error,
            )}
            givePending={giveMutation.isPending}
            savePending={saveMutation.isPending}
            removePending={clearMutation.isPending}
            onGive={(
              discordUserId: DiscordAccountId,
              permissions: Permission[],
              done: () => void,
            ) => {
              giveMutation.mutate(
                { guildId, discordUserId, permissions },
                outcomeOf("access_granted", done),
              );
            }}
            onSave={(discordUserId, permissions, done) => {
              saveMutation.mutate(
                {
                  guildId,
                  discordUserId: DiscordAccountIdSchema.parse(discordUserId),
                  permissions,
                },
                outcomeOf("access_updated", done),
              );
            }}
            onRemove={(discordUserId) => {
              clearMutation.mutate({
                guildId,
                discordUserId: DiscordAccountIdSchema.parse(discordUserId),
              });
            }}
          />
        </>
      )}
    </LoadingBlock>
  );
}
