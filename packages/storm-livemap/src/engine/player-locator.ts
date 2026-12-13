import {
  LocateMeResponseSchema,
  RememberedIdentitySchema,
  type LocateMatch,
  type OnlinePlayer,
  type RememberedIdentity,
} from "#src/engine/livemap-contract.ts";

export const REMEMBERED_IDENTITY_KEY = "storm-livemap-me";

export type LocateTier = "query" | "remembered" | "forum" | "ip";

export type UrlPlayerQuery = {
  readonly target: string;
  readonly autoFollow: boolean;
};

export type LocateDecision =
  | { readonly kind: "none" }
  | {
      readonly kind: "matched";
      readonly tier: LocateTier;
      readonly player: OnlinePlayer;
      readonly action: "follow" | "center" | "indicator-only";
    }
  | {
      readonly kind: "disambiguate";
      readonly tier: "ip";
      readonly players: readonly OnlinePlayer[];
    };

export type LocateResolutionInput = {
  readonly onlinePlayers: readonly OnlinePlayer[];
  readonly urlQuery: UrlPlayerQuery | null;
  readonly remembered: RememberedIdentity | null;
  readonly verifiedMinecraftName: string | null;
  readonly ipMatches: readonly LocateMatch[];
  readonly hasCoordinateHash: boolean;
  readonly optedOut: boolean;
};

const EXPLICIT_COORD_HASH_RE =
  /^[^:]+:-?\d+(?:\.\d+)?:-?\d+(?:\.\d+)?:-?\d+(?:\.\d+)?(?::.*)?$/u;

export function hasExplicitCoordinateHash(hash: string): boolean {
  const trimmed = hash.trim();
  return (
    trimmed !== "" && trimmed !== "#" && EXPLICIT_COORD_HASH_RE.test(trimmed)
  );
}

export function parseUrlPlayerQuery(search: string): UrlPlayerQuery | null {
  const params = new URLSearchParams(search);
  const follow = params.get("follow")?.trim();
  if (follow !== undefined && follow !== "") {
    return { target: follow, autoFollow: true };
  }
  const player = params.get("player")?.trim();
  return player === undefined || player === ""
    ? null
    : { target: player, autoFollow: false };
}

export function readRememberedIdentity(
  storage: Pick<Storage, "getItem"> = globalThis.localStorage,
): RememberedIdentity | null {
  try {
    const raw = storage.getItem(REMEMBERED_IDENTITY_KEY);
    if (raw === null || raw === "") {
      return null;
    }
    const rawJson: unknown = JSON.parse(raw);
    const parsed = RememberedIdentitySchema.safeParse(rawJson);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function saveRememberedIdentity(
  identity: RememberedIdentity,
  storage: Pick<Storage, "setItem"> = globalThis.localStorage,
): void {
  try {
    const validated = RememberedIdentitySchema.parse(identity);
    storage.setItem(REMEMBERED_IDENTITY_KEY, JSON.stringify(validated));
  } catch {
    // Storage may be unavailable in private browsing contexts.
  }
}

export function clearRememberedIdentity(
  storage: Pick<Storage, "removeItem"> = globalThis.localStorage,
): void {
  try {
    storage.removeItem(REMEMBERED_IDENTITY_KEY);
  } catch {
    // Ignore storage errors.
  }
}

function findOnlinePlayer(
  players: readonly OnlinePlayer[],
  matcher: {
    readonly uuid?: string | undefined;
    readonly name?: string | undefined;
  },
): OnlinePlayer | undefined {
  if (matcher.uuid !== undefined && matcher.uuid !== "") {
    const targetUuid = matcher.uuid.toLowerCase();
    const byUuid = players.find((p) => p.uuid.toLowerCase() === targetUuid);
    if (byUuid !== undefined) {
      return byUuid;
    }
  }
  if (matcher.name !== undefined && matcher.name !== "") {
    const targetName = matcher.name.toLowerCase();
    return players.find((p) => p.name.toLowerCase() === targetName);
  }
  return undefined;
}

function matchOnlineIpPlayers(
  onlinePlayers: readonly OnlinePlayer[],
  ipMatches: readonly LocateMatch[],
): OnlinePlayer[] {
  const seen = new Set<string>();
  const matched: OnlinePlayer[] = [];
  for (const item of ipMatches) {
    const player = findOnlinePlayer(onlinePlayers, {
      uuid: item.uuid,
      name: item.name,
    });
    if (player !== undefined && !seen.has(player.uuid)) {
      seen.add(player.uuid);
      matched.push(player);
    }
  }
  return matched;
}

function resolveQueryTier(
  onlinePlayers: readonly OnlinePlayer[],
  urlQuery: UrlPlayerQuery | null,
  hasCoordinateHash: boolean,
): LocateDecision | null {
  if (urlQuery === null) {
    return null;
  }
  const matched = findOnlinePlayer(onlinePlayers, {
    name: urlQuery.target,
    uuid: urlQuery.target,
  });
  if (matched === undefined) {
    return null;
  }
  const action = urlQuery.autoFollow
    ? "follow"
    : hasCoordinateHash
      ? "indicator-only"
      : "center";
  return { kind: "matched", tier: "query", player: matched, action };
}

function resolveAutoTiers(
  input: LocateResolutionInput,
  defaultAction: "center" | "indicator-only",
): LocateDecision {
  // Tier 2: Remembered localStorage identity ("This is me")
  if (input.remembered !== null) {
    const matched = findOnlinePlayer(input.onlinePlayers, {
      uuid: input.remembered.uuid,
      name: input.remembered.name,
    });
    if (matched !== undefined) {
      return {
        kind: "matched",
        tier: "remembered",
        player: matched,
        action: defaultAction,
      };
    }
  }

  // Tier 3: A Minecraft identity verified by the signed-in forum account.
  const verifiedName = input.verifiedMinecraftName?.trim() ?? "";
  if (verifiedName !== "") {
    const matched = findOnlinePlayer(input.onlinePlayers, {
      name: verifiedName,
    });
    if (matched !== undefined) {
      return {
        kind: "matched",
        tier: "forum",
        player: matched,
        action: defaultAction,
      };
    }
  }

  // Tier 4: Privacy-safe ephemeral IP-hash lookup (storm-stats)
  const ipOnline = matchOnlineIpPlayers(input.onlinePlayers, input.ipMatches);
  if (ipOnline.length === 1 && ipOnline[0] !== undefined) {
    return {
      kind: "matched",
      tier: "ip",
      player: ipOnline[0],
      action: defaultAction,
    };
  }
  if (ipOnline.length >= 2) {
    return { kind: "disambiguate", tier: "ip", players: ipOnline };
  }
  return { kind: "none" };
}

export function resolveLocateDecision(
  input: LocateResolutionInput,
): LocateDecision {
  if (input.onlinePlayers.length === 0) {
    return { kind: "none" };
  }

  const queryMatch = resolveQueryTier(
    input.onlinePlayers,
    input.urlQuery,
    input.hasCoordinateHash,
  );
  if (queryMatch !== null) {
    return queryMatch;
  }

  if (input.optedOut) {
    return { kind: "none" };
  }

  const defaultAction = input.hasCoordinateHash ? "indicator-only" : "center";
  return resolveAutoTiers(input, defaultAction);
}

export async function fetchLocateMe(
  apiUrl: string,
  signal?: AbortSignal,
): Promise<readonly LocateMatch[]> {
  try {
    const response = await fetch(apiUrl, {
      method: "GET",
      credentials: "omit",
      cache: "no-store",
      ...(signal === undefined ? {} : { signal }),
    });
    if (!response.ok) {
      return [];
    }
    const json: unknown = await response.json();
    const parsed = LocateMeResponseSchema.safeParse(json);
    return parsed.success ? parsed.data.matches : [];
  } catch {
    return [];
  }
}
