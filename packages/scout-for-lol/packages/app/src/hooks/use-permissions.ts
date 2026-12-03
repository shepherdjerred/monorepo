import {
  type DiscordGuildId,
  type Permission,
  type PermissionSet,
  createPermissionSet,
} from "@scout-for-lol/data";
import { useMemo } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  type QueryError,
  resolvePermissionQueryError,
  shouldQueryScopedPermissions,
} from "#src/lib/player/permission-query-state.ts";

const EMPTY_PERMISSIONS: Permission[] = [];
const EMPTY_PERMISSION_SET = createPermissionSet(EMPTY_PERMISSIONS);

export type GuildPermissions = {
  /**
   * The caller's permission set — the same `can(resource, action)` the API
   * runs. Empty until `access` resolves, so a consumer that only asks
   * `can(...)` hides the control until the answer is known and needs no
   * loading branch of its own.
   */
  perms: PermissionSet;
  /**
   * Whether the permission bootstrap can be rendered against.
   *
   * This replaces the `isLoading` / `error` pair. Those were two fields
   * describing one state machine, and nothing stopped a consumer from reading
   * one without the other — `isLoading` false with `error` set reads as
   * "loaded" to anyone who only checked the first. As a `Loaded` it is one
   * value with one answer. It never reports `degraded`: a `listManageable`
   * refetch that fails over a cached entry is an authorization the server
   * declined to reconfirm, so it fails closed.
   */
  access: Loaded<PermissionSet>;
  /** True once loaded if the caller holds any permission in this guild. */
  hasAccess: boolean;
  /** Retry whichever authorization source is active for this scope. */
  retry: () => void;
};

/**
 * The signed-in user's effective permissions in a guild, built from the same
 * `createPermissionSet` primitive the backend uses. Reads the cached
 * `guild.listManageable` entry; falls back to `guild.myPermissions` for
 * deep-links where the guild isn't in that list yet.
 */
export function usePermissions(
  guildId: DiscordGuildId | undefined,
): GuildPermissions {
  const trpc = useTRPC();
  const listQuery = useQuery(trpc.guild.listManageable.queryOptions());
  const entry = listQuery.data?.find((g) => g.id === guildId);
  const fallbackEnabled = shouldQueryScopedPermissions({
    guildId,
    listStatus: listQuery.status,
    hasListEntry: entry !== undefined,
  });

  const myQuery = useQuery({
    ...trpc.guild.myPermissions.queryOptions({ guildId: guildId ?? "" }),
    enabled: fallbackEnabled,
    retry: false,
  });

  const permissions =
    entry?.permissions ??
    (fallbackEnabled ? myQuery.data : undefined) ??
    EMPTY_PERMISSIONS;
  const perms = useMemo(() => createPermissionSet(permissions), [permissions]);

  const resolvingFallback =
    entry === undefined && fallbackEnabled && myQuery.isLoading;
  const isLoading = listQuery.isLoading || resolvingFallback;
  const fallbackSucceeded =
    entry === undefined && fallbackEnabled && myQuery.isSuccess;
  const error = resolvePermissionQueryError({
    hasListEntry: entry !== undefined,
    fallbackSucceeded,
    listError: listQuery.error,
    fallbackError: fallbackEnabled ? myQuery.error : null,
  });
  const resolved = entry !== undefined || fallbackSucceeded;
  const access = permissionAccess({
    perms,
    error,
    resolved,
    staleError: entry === undefined ? null : listQuery.error,
  });

  return {
    perms: access.status === "done" ? perms : EMPTY_PERMISSION_SET,
    access,
    hasAccess: !isLoading && access.status === "done" && permissions.length > 0,
    retry: () => {
      if (entry === undefined && fallbackEnabled) {
        void myQuery.refetch();
      } else {
        void listQuery.refetch();
      }
    },
  };
}

/**
 * A failed refresh of a cached permission entry also closes the workspace.
 * Only a fresh authorization result can make it available again.
 */
function permissionAccess(args: {
  perms: PermissionSet;
  error: QueryError | null;
  resolved: boolean;
  staleError: QueryError | null;
}): Loaded<PermissionSet> {
  if (args.error !== null) {
    return Loaded.failed(args.error, ["permissions"]);
  }
  if (!args.resolved) {
    return Loaded.loading();
  }
  // A stale error is deliberately `error`, not `degraded`. This hook is the gate for the whole
  // `/g/:guildId` subtree, and its consumers branch on `loading` and `error`
  // only — so a `degraded` here would fall through and render the permission-
  // gated workspace on permissions the server just failed to reconfirm. A
  // permission model has to fail closed; the cost is that a transient blip
  // closes the workspace until the next successful read.
  return args.staleError === null
    ? Loaded.done(args.perms)
    : Loaded.failed(args.staleError, ["permissions"]);
}
