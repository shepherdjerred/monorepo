import {
  type DiscordGuildId,
  type Permission,
  DiscordGuildIdSchema,
} from "@scout-for-lol/data";
import { serverPath } from "#src/lib/server/server-path.ts";

export type NavigationItem = { label: string; to: string };

/** A server as the menu lists it. */
export type ServerMenuEntry = { id: DiscordGuildId; name: string };

export type NavigationGroup = {
  label: "You" | "League" | "Servers";
  items: readonly NavigationItem[];
};

export type NavigationAvailability = {
  exploreAvailable: boolean;
  profilesAvailable: boolean;
  challengesAvailable: boolean;
  clashAvailable: boolean;
  /**
   * Known to share no server. Hides Competitions and Reports, which all belong
   * to a server today; they come back with personal ones (AI-2803).
   */
  sharesNoServer: boolean;
};

/** Where "Add a server" goes: Discord's install flow, and every server you manage. */
const ADD_SERVER_PATH = "/manage";

/**
 * The app menu. Hall of Fame, Duels and Dares belong to one server, so they
 * are linked from that server's page and not here.
 */
export function navigationGroups(
  input: NavigationAvailability & { servers: readonly ServerMenuEntry[] },
): NavigationGroup[] {
  const groups: NavigationGroup[] = [
    {
      label: "You",
      items: [
        // One Home for everyone: it answers with or without a shared server.
        { label: "Home", to: "/" },
        ...(input.exploreAvailable
          ? [{ label: "Explore", to: "/explore" }]
          : []),
        ...(input.profilesAvailable
          ? [{ label: "Friends", to: "/players" }]
          : []),
        ...(input.sharesNoServer
          ? []
          : [
              { label: "Competitions", to: "/competitions" },
              { label: "Reports", to: "/reports" },
            ]),
        ...(input.challengesAvailable
          ? [{ label: "Challenges", to: "/challenges" }]
          : []),
      ],
    },
    {
      label: "League",
      items: [
        ...(input.profilesAvailable
          ? [{ label: "Champions", to: "/champions" }]
          : []),
        ...(input.clashAvailable ? [{ label: "Clash", to: "/clash" }] : []),
      ],
    },
    {
      label: "Servers",
      items: [
        ...input.servers.map((server) => ({
          label: server.name,
          to: serverPath(server.id),
        })),
        { label: "Add a server", to: ADD_SERVER_PATH },
      ],
    },
  ];
  return groups.filter((group) => group.items.length > 0);
}

/** Pages that sit under a menu entry without sharing its path. */
const MENU_PATHS: readonly { prefix: string; to: string }[] = [
  { prefix: "/explore", to: "/explore" },
  { prefix: "/players", to: "/players" },
  { prefix: "/competitions", to: "/competitions" },
  { prefix: "/reports", to: "/reports" },
  { prefix: "/challenges", to: "/challenges" },
  { prefix: "/challenge-runs", to: "/challenges" },
  { prefix: "/champions", to: "/champions" },
  { prefix: "/clash", to: "/clash" },
  { prefix: ADD_SERVER_PATH, to: ADD_SERVER_PATH },
];

/**
 * The menu entry the open page belongs to. Every page of one server, its
 * management and its features included, belongs to that server's entry.
 */
export function currentNavigationTarget(location: {
  pathname: string;
  search: string;
}): string | undefined {
  const { pathname } = location;
  if (pathname === "/") return "/";
  const guildId =
    /^\/(?:servers|g|halls|duels)\/([^/]+)/.exec(pathname)?.[1] ??
    (pathname === "/dares"
      ? new URLSearchParams(location.search).get("server")
      : undefined);
  const guild = DiscordGuildIdSchema.safeParse(guildId);
  if (guild.success) return serverPath(guild.data);
  return MENU_PATHS.find(
    ({ prefix }) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )?.to;
}

export type AccountMenuAvailability = {
  /**
   * Whether the server would serve the operations console to this session.
   *
   * Read off an operations procedure rather than a client-side flag, because
   * the two checks behind it are the allowlist and the rollout flag, and only
   * the server can answer either. Absent means "do not offer it", which is what
   * every non-operator sees.
   */
  operationsAvailable?: boolean;
  inboxAvailable?: boolean;
};

export function accountMenuItems(
  input: AccountMenuAvailability,
): NavigationItem[] {
  return [
    { label: "Your accounts", to: "/settings" },
    { label: "Help", to: "/feedback" },
    // Only for an operator the server has already agreed to serve. Hiding it
    // is not the access control: the operations router refuses a non-operator
    // whatever this list says. It only keeps the menu from advertising a
    // surface that would refuse the reader.
    ...(input.operationsAvailable === true
      ? [{ label: "Operations", to: "/operations/matches" }]
      : []),
    ...(input.inboxAvailable === true
      ? [{ label: "Support inbox", to: "/operations/inbox" }]
      : []),
  ];
}

export type GuildNavigationItem = {
  to: string;
  label: string;
  permission: Permission;
  additionalPermissions?: readonly Permission[];
  feature?: "customs" | "hall_of_fame";
};

export const GUILD_NAVIGATION_ITEMS: readonly GuildNavigationItem[] = [
  {
    to: "customs",
    label: "Customs",
    permission: { resource: "customs", action: "read" },
    feature: "customs",
  },
  {
    to: "subscriptions",
    label: "Manage server",
    permission: { resource: "subscriptions", action: "read" },
  },
  {
    to: "players",
    label: "Players",
    permission: { resource: "players", action: "read" },
  },
  {
    to: "competitions",
    label: "Competitions",
    permission: { resource: "competitions", action: "read" },
  },
  {
    to: "reports",
    label: "Reports",
    permission: { resource: "reports", action: "read" },
  },
  {
    to: "hall-of-fame",
    label: "Hall settings",
    permission: { resource: "reports", action: "read" },
    additionalPermissions: [{ resource: "reports", action: "update" }],
    feature: "hall_of_fame",
  },
  {
    to: "audit",
    label: "History",
    permission: { resource: "audit", action: "read" },
  },
  {
    to: "access",
    label: "Access",
    permission: { resource: "roles", action: "read" },
  },
];

export function visibleGuildNavigationItems(
  canRead: (permission: Permission) => boolean,
  customsHistoryAvailable = false,
  hallOfFameEnabled = false,
): readonly GuildNavigationItem[] {
  return GUILD_NAVIGATION_ITEMS.filter(
    (item) =>
      canRead(item.permission) &&
      (item.additionalPermissions?.every((permission) => canRead(permission)) ??
        true) &&
      (item.feature !== "customs" || customsHistoryAvailable) &&
      (item.feature !== "hall_of_fame" || hallOfFameEnabled),
  );
}

/** The section used when a server workspace opens at its index route. */
export function resolveGuildWorkspaceLanding(
  canRead: (permission: Permission) => boolean,
  customsHistoryAvailable = false,
  hallOfFameEnabled = false,
): string | undefined {
  return visibleGuildNavigationItems(
    canRead,
    customsHistoryAvailable,
    hallOfFameEnabled,
  )[0]?.to;
}

export function guildWorkspacePath(guildId: string): string {
  return `/g/${guildId}`;
}

export type AppShellMode = "focused" | "workspace";

export function resolveAppShellMode(
  pathname: string,
  signedIn: boolean,
): AppShellMode {
  if (!signedIn) return "focused";
  return pathname === "/welcome" ||
    pathname === "/installed" ||
    pathname === "/login" ||
    pathname.startsWith("/explore/s/")
    ? "focused"
    : "workspace";
}

export function guildIdFromAppPath(
  pathname: string,
): DiscordGuildId | undefined {
  const parsed = DiscordGuildIdSchema.safeParse(
    /^\/g\/([^/]+)/.exec(pathname)?.[1],
  );
  return parsed.success ? parsed.data : undefined;
}

export function isExplorePath(pathname: string): boolean {
  return (
    pathname === "/explore" ||
    pathname.startsWith("/explore/") ||
    pathname.startsWith("/app/explore")
  );
}

export function shouldRenderGlobalFooter(pathname: string): boolean {
  return !isExplorePath(pathname);
}
