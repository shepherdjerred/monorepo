import { useRouteGuildId } from "#src/lib/routes/route-params.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { Link, Outlet, useLocation } from "react-router";
import { FriendlyPageLoading } from "#src/components/friendly-page.tsx";
import { GuildOverview } from "#src/routes/lazy-routes.ts";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { DiscordGuildId, Permission } from "@scout-for-lol/data";
import { useTRPC } from "#src/lib/query/trpc.ts";
import { usePermissions } from "#src/hooks/use-permissions.ts";
import {
  ForbiddenPanel,
  permissionLabel,
} from "#src/components/chrome/forbidden-panel.tsx";
import { GuildSectionNav } from "#src/components/chrome/guild-section-nav.tsx";
import { ErrorPanel } from "#src/components/chrome/route-error-panel.tsx";
import { useGuildAnalyticsContext } from "#src/hooks/use-guild-analytics-context.ts";
import { permissionsForGuildActionRoute } from "#src/lib/player/guild-route-permissions.ts";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import {
  GUILD_NAVIGATION_ITEMS,
  resolveGuildWorkspaceLanding,
  visibleGuildNavigationItems,
} from "#src/lib/routes/app-navigation.ts";
import { analyticsContextRoute } from "#src/lib/analytics.ts";

export function GuildWorkspace() {
  const guildId = useRouteGuildId();
  const location = useLocation();
  const trpc = useTRPC();
  // Reuse the guild list already fetched by the picker (same query key →
  // served from cache; auto-fetches if the user deep-linked here).
  const { data: guilds } = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const guild = guilds?.find((g) => g.id === guildId);
  const { perms, access, hasAccess, retry } = usePermissions(guildId);

  // This is the only component mounted for every `/g/:guildId/*` route, so it
  // owns the guild super property: every subsequent event — autocapture and
  // pageviews included — carries the guild, and leaving the workspace clears it.
  //
  // `guildId` is an unvalidated route param until `usePermissions` resolves, so
  // registering it eagerly would let any signed-in visitor deep-link
  // `/g/<anything>` and stamp an arbitrary value onto every event the
  // unauthorized view emits — attacker-controlled and unbounded in cardinality.
  // Wait for the server to confirm access; the property stays cleared on
  // validation or authorization failure.
  //
  // The root layout holds this route's first pageview — and all autocapture —
  // until this effect reports the answer. On a cold deep link the permission
  // queries have not resolved on first render, and an entry pageview emitted
  // then would permanently lack `guild_id`: the property registers later, but
  // no replacement pageview is ever sent, and that entry event is the
  // installation-to-guild signal the whole join exists for.
  const contextRoute = analyticsContextRoute(location.pathname);
  useGuildAnalyticsContext({
    contextRoute,
    loading: access.status === "loading",
    guildId: hasAccess ? guildId : undefined,
  });

  if (guildId === undefined) {
    return (
      <div className="mx-auto max-w-5xl px-6 py-8 sm:px-8 sm:py-12">
        <p className="text-sm text-scout-danger">Missing guild id</p>
      </div>
    );
  }

  // The active section is the first path segment after `/g/:guildId/`. Gate the
  // rendered child on that section's read permission so a member holding only,
  // say, `reports:read` can't deep-link `/subscriptions` or `/access` (any grant
  // used to open every route). Form routes bypass this broad section gate and
  // reach their exact create-only or update-plus-read gate below.
  const activeSection = /^\/g\/[^/]+\/([^/]+)/.exec(location.pathname)?.[1];
  const activeNav = GUILD_NAVIGATION_ITEMS.find(
    (item) => item.to === activeSection,
  );
  const actionRoutePermissions = permissionsForGuildActionRoute(
    location.pathname,
  );
  // Redesigned pages head themselves; the older sections share this heading.
  const ownHeading =
    hasOwnHeading(activeSection) || PLAYER_PAGE_PATH.test(location.pathname);
  return (
    <div
      className={
        ownHeading
          ? undefined
          : "mx-auto max-w-5xl space-y-6 px-6 py-8 sm:px-8 sm:py-12"
      }
    >
      {ownHeading ? null : (
        <SharedHeading
          guildId={guildId}
          guild={hasAccess ? guild : undefined}
          sections={
            hasAccess
              ? visibleGuildNavigationItems(
                  (permission) =>
                    perms.can(permission.resource, permission.action),
                  guild?.customsHistoryAvailable ?? false,
                  guild?.hallOfFameEnabled ?? false,
                )
              : undefined
          }
        />
      )}
      <LoadingBlock
        values={{ access }}
        renderError={(errors) => (
          <PermissionLoadError
            message={Loaded.messageOf(errors[0].error)}
            onRetry={retry}
          />
        )}
      >
        {({ access: permissions }) => {
          if (!hasAccess) {
            return (
              <ForbiddenPanel
                title="No access to this server"
                message="You aren't a member of this server, or a Scout admin hasn't granted you access yet."
              />
            );
          }
          if (
            actionRoutePermissions === null &&
            activeNav !== undefined &&
            permissions.cannot(
              activeNav.permission.resource,
              activeNav.permission.action,
            )
          ) {
            return (
              <ForbiddenPanel
                title={`No access to ${activeNav.label}`}
                message={`Ask a Scout admin to grant you ${activeNav.label} access.`}
              />
            );
          }
          return <Outlet key={guildId} />;
        }}
      </LoadingBlock>
    </div>
  );
}

/** Heading and section tabs for the pages that don't draw their own. */
function SharedHeading(props: {
  guildId: DiscordGuildId;
  guild: { name: string } | undefined;
  sections: ReturnType<typeof visibleGuildNavigationItems> | undefined;
}) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-scout-subtle">
            Guild
          </p>
          <h1 className="font-serif text-3xl font-bold tracking-tight text-scout-ink">
            {props.guild?.name ?? "…"}
          </h1>
        </div>
        <Link
          to="/welcome"
          className="text-sm font-medium text-scout-subtle hover:text-scout-ink"
        >
          Setup guide
        </Link>
      </div>
      {props.sections === undefined ? null : (
        <GuildSectionNav guildId={props.guildId} items={props.sections} />
      )}
    </>
  );
}

/** One player's page draws its own title; the list of players does not. */
const PLAYER_PAGE_PATH = /^\/g\/[^/]+\/players\/[^/]+$/;

/** Sections whose page draws its own title; `undefined` is the index. */
const OWN_HEADING: ReadonlySet<string | undefined> = new Set([
  undefined,
  "subscriptions",
  "channels",
  "add-player",
  "access",
  "audit",
]);

function hasOwnHeading(section: string | undefined): boolean {
  return OWN_HEADING.has(section);
}

/**
 * Index element for `/g/:guildId`: the server's overview, which shows each part
 * the caller may read. Rendered inside
 * {@link GuildWorkspace}'s outlet, so the "no access at all" case is already
 * handled by the parent.
 */
export function GuildSectionIndex() {
  const guildId = useRouteGuildId();
  const trpc = useTRPC();
  const guildsQuery = useQuery(
    trpc.guild.listManageable.queryOptions(undefined, {
      staleTime: STALE_TIME_SLOW_LIST,
    }),
  );
  const { perms, access } = usePermissions(guildId);

  if (access.status === "loading" || guildsQuery.isLoading) {
    return <FriendlyPageLoading />;
  }
  if (access.status === "error")
    return (
      <PermissionLoadError message={Loaded.messageOf(access.errors[0].error)} />
    );
  const guild = guildsQuery.data?.find((candidate) => candidate.id === guildId);
  const first = resolveGuildWorkspaceLanding(
    (permission) => perms.can(permission.resource, permission.action),
    guild?.customsHistoryAvailable ?? false,
    guild?.hallOfFameEnabled ?? false,
  );
  if (first === undefined) {
    return (
      <ForbiddenPanel
        title="No readable sections"
        message="Your access doesn't include any viewable section yet. Ask a Scout admin to grant you access."
      />
    );
  }
  return <GuildOverview />;
}

/** Block a form route unless the caller holds every required permission. */
export function GuildPermissionsGate(props: {
  permissions: readonly Permission[];
  children: ReactNode;
}) {
  const guildId = useRouteGuildId();
  const { perms, access } = usePermissions(guildId);

  if (guildId === undefined) {
    return (
      <ForbiddenPanel
        title="Missing guild id"
        message="This permission-gated route requires a guild."
      />
    );
  }
  if (access.status === "loading") return null;
  if (access.status === "error")
    return (
      <PermissionLoadError message={Loaded.messageOf(access.errors[0].error)} />
    );
  const missing = props.permissions.find((permission) =>
    perms.cannot(permission.resource, permission.action),
  );
  if (missing !== undefined) {
    return (
      <ForbiddenPanel
        title="Action not permitted"
        message={`You need “${permissionLabel(missing)}” to open this page.`}
      />
    );
  }
  return props.children;
}

function PermissionLoadError(props: { message: string; onRetry?: () => void }) {
  return (
    <ErrorPanel
      title="Unable to load access"
      message={props.message}
      {...(props.onRetry === undefined ? {} : { onRetry: props.onRetry })}
    />
  );
}
