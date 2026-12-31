/**
 * Feature Flags and Limits System
 *
 * Centralized, type-safe configuration for integer limits and boolean flags
 * with hierarchical override support.
 *
 * Design principles:
 * - Type-safe: String literal types for flag/limit names with compile-time checking
 * - Hierarchical overrides: Most-specific match wins
 * - Extensible attributes: Support server, user, player, and custom dimensions
 * - Code-based storage: All configs defined in TypeScript
 * - Explicit defaults: Every limit returns a number (large values for "unlimited")
 */

import { resolveEnvironment } from "#src/configuration.ts";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import type { FlagUser } from "#src/configuration/flag-user.ts";
import { isEnabled } from "@shepherdjerred/feature-flags";
import { isAbsent } from "@shepherdjerred/feature-flags/flag-result.ts";
import type { ScoutBooleanFlagKey } from "@shepherdjerred/feature-flags/managed-flag-keys.generated.ts";

// ============================================================================
// Attribute Types
// ============================================================================

/**
 * Attributes that can be used for limit/flag lookups
 */
export type FlagAttributes = {
  server?: DiscordGuildId;
  user?: FlagUser;
  player?: number;
  [key: string]: string | number | undefined;
};

// ============================================================================
// Limit Registry
// ============================================================================

/**
 * Override definition for limits
 */
type LimitOverride = {
  value: number | "unlimited";
  attributes: FlagAttributes;
};

/**
 * Limit configuration
 */
type LimitConfig = {
  default: number;
  overrides: LimitOverride[];
};

export type LimitName =
  | "player_subscriptions"
  | "accounts"
  | "competitions_per_owner"
  | "competitions_per_server"
  | "reports_per_owner_per_server"
  | "reports_per_server";

const ME = DiscordAccountIdSchema.parse("160509172704739328");
export { ME };
export const MY_SERVER = DiscordGuildIdSchema.parse("1337623164146155593");

/**
 * Central registry for all integer limits
 */
const LIMIT_REGISTRY: Record<LimitName, LimitConfig> = {
  player_subscriptions: {
    default: 75,
    overrides: [{ value: "unlimited", attributes: { server: MY_SERVER } }],
  },
  accounts: {
    default: 50,
    overrides: [{ value: "unlimited", attributes: { server: MY_SERVER } }],
  },
  competitions_per_owner: {
    default: 1,
    overrides: [
      {
        value: "unlimited",
        attributes: { user: ME },
      },
    ],
  },
  competitions_per_server: {
    default: 2,
    overrides: [
      {
        value: "unlimited",
        attributes: { user: ME },
      },
    ],
  },
  reports_per_owner_per_server: {
    default: 2,
    overrides: [
      {
        value: "unlimited",
        attributes: { user: ME },
      },
    ],
  },
  reports_per_server: {
    default: 3,
    overrides: [
      {
        value: "unlimited",
        attributes: { user: ME },
      },
    ],
  },
};

// ============================================================================
// Flag Registry
// ============================================================================

/**
 * Override definition for flags
 */
type FlagOverride = {
  value: boolean;
  attributes: FlagAttributes;
  /**
   * Early access outside production, and nothing more.
   *
   * The registry is the fail-closed fallback for when Flags is unavailable,
   * and the beta guild carries the same Discord id in both deployments. An
   * unqualified rollout here would therefore switch a surface on in production
   * for that guild the moment its hard disable is lifted. Marking the override
   * beta-only keeps the fallback matching Flags's production state, where the
   * same flags carry no rollout at all.
   */
  betaOnly?: true;
};

type FlagConfig = {
  default: boolean;
  overrides: FlagOverride[];
};

export type FlagName =
  | `ai_reports_${"enabled" | "unlimited"}`
  | "dares_enabled"
  | "dare_notifications_enabled"
  | "challenge_runs_enabled"
  | "clash_surface"
  | "debug"
  | "duels_enabled"
  | "explore_creation_enabled"
  | "explore_on_demand_riot_enabled"
  | "feature_tips_enabled"
  | "hall_of_fame_enabled"
  | "initial_match_history_import_enabled"
  | `scout_client_${"ingestion" | "result_recovery"}`
  | "scout_desktop_explore_enabled"
  | "scout_desktop_coach"
  | "scout_coach_live_answers"
  | "scout_desktop_voice"
  | "scout_coach_proactive"
  | "scout_operations_console_enabled"
  | "scout_support_conversations_enabled"
  | "scout_support_central_intake_enabled"
  | "scout-consumer-player-profiles-enabled"
  | "riot_account_linking_enabled"
  | "scout_solo_access_enabled"
  | "voice_assistant_enabled";

/**
 * Compile-time proof that every local flag name remains a managed boolean flag:
 * adding a name here that Flags does not know fails typecheck at this line.
 */
type AssertFlagNameSubset<T extends ScoutBooleanFlagKey> = T;

/** Flags is authoritative when available. The registry remains a fail-closed
 * compatibility seed and test fixture for provider-unavailable evaluations. */
export type PolicyFlagName = AssertFlagNameSubset<FlagName>;

const PRODUCTION_HARD_DISABLED_FLAGS: ReadonlySet<FlagName> = new Set<FlagName>(
  [
    "dares_enabled",
    "dare_notifications_enabled",
    "duels_enabled",
    "voice_assistant_enabled",
    // Riot's published policy prohibits unprompted alerts from live game
    // state. `coach/proactive-policy.ts` refuses the route in production
    // before it reads this flag; this keeps every other reader closed too.
    "scout_coach_proactive",
  ],
);

export function isFeatureHardDisabled(name: FlagName): boolean {
  return (
    resolveEnvironment() === "prod" && PRODUCTION_HARD_DISABLED_FLAGS.has(name)
  );
}

/**
 * The registry overrides that apply to the running deployment.
 *
 * Production drops every beta-only rollout, so a flag whose only affirmative
 * entry is beta early access falls back to its default there. This is what
 * keeps lifting a hard disable from switching a surface on by itself: the
 * production decision moves to Flags rather than arriving with the deploy.
 */
function applicableOverrides(config: FlagConfig): FlagOverride[] {
  return resolveEnvironment() === "prod"
    ? config.overrides.filter((override) => override.betaOnly !== true)
    : config.overrides;
}

/**
 * Central registry for all boolean flags
 */
const FLAG_REGISTRY: Record<FlagName, FlagConfig> = {
  riot_account_linking_enabled: { default: true, overrides: [] },
  /**
   * Access for a signed-in person who shares no server with Scout. Read per
   * person, by `consumer/viewer/` alone. Off means they are refused as before.
   */
  scout_solo_access_enabled: { default: false, overrides: [] },
  hall_of_fame_enabled: {
    default: false,
    overrides: [
      { value: true, attributes: { server: MY_SERVER }, betaOnly: true },
    ],
  },
  challenge_runs_enabled: {
    default: false,
    overrides: [
      { value: true, attributes: { server: MY_SERVER }, betaOnly: true },
    ],
  },
  clash_surface: {
    default: false,
    overrides: [
      { value: true, attributes: { server: MY_SERVER }, betaOnly: true },
    ],
  },
  duels_enabled: {
    default: false,
    overrides: [
      { value: true, attributes: { server: MY_SERVER }, betaOnly: true },
    ],
  },
  ai_reports_enabled: { default: true, overrides: [] },
  ai_reports_unlimited: {
    default: false,
    overrides: [{ value: true, attributes: { user: ME }, betaOnly: true }],
  },
  // Free Dares remain limited to the existing beta guild audience.
  dares_enabled: {
    default: false,
    overrides: [{ value: true, attributes: { server: MY_SERVER } }],
  },
  dare_notifications_enabled: {
    default: false,
    overrides: [],
  },
  // Feature-discovery tips append a line to messages Scout already sends, so
  // they reach every reader of a channel rather than an opted-in subset. Beta
  // first, and the percent and cooldown in dynamic config bound the noise once
  // it is on.
  feature_tips_enabled: {
    default: false,
    overrides: [
      { value: true, attributes: { server: MY_SERVER }, betaOnly: true },
    ],
  },
  debug: {
    default: false,
    overrides: [{ value: true, attributes: { user: ME } }],
  },
  /**
   * Confirming an Explore-prepared report, subscription or competition.
   *
   * One flag covers all three kinds: which entities a given person may create
   * is already decided by per-entity RBAC at confirm time, so a per-kind flag
   * would only duplicate that. Deliberately absent from
   * `PRODUCTION_HARD_DISABLED_FLAGS` — this is meant to ramp through Flags
   * rather than stay beta-only. It is re-read at confirm time, so revoking it
   * blocks intents that were already prepared.
   */
  explore_creation_enabled: { default: true, overrides: [] },
  /** On-demand Riot reads are beta-only until their cost and rate impact settle. */
  explore_on_demand_riot_enabled: {
    default: false,
    overrides: [
      { value: true, attributes: { server: MY_SERVER }, betaOnly: true },
    ],
  },
  /**
   * Offering the durable-pipeline operations console.
   *
   * VISIBILITY only. Who may operate the pipeline is the Git-managed allowlist
   * in `operations/operator-allowlist.ts`, checked server-side on every
   * operations procedure — this flag can only ever take the surface away, never
   * grant anyone access to it, and turning it on for a non-operator changes
   * nothing.
   *
   * Deliberately absent from `PRODUCTION_HARD_DISABLED_FLAGS`: an operations
   * console that cannot exist in production is an operations console for the
   * environment that needs it least. It ramps through Flags instead, and is
   * re-read at confirm time so revoking it also blocks intents already
   * prepared.
   */
  scout_operations_console_enabled: { default: true, overrides: [] },
  scout_support_conversations_enabled: { default: false, overrides: [] },
  scout_support_central_intake_enabled: {
    // The live flag switches intake after the frozen import. A declaration
    // can ship before the receipt commits, so it cannot switch the writer.
    default: false,
    overrides: [],
  },
  initial_match_history_import_enabled: { default: true, overrides: [] },
  "scout-consumer-player-profiles-enabled": {
    default: false,
    overrides: [],
  },
  /**
   * The Scout Client: pairing, ingestion, and every read of stored client
   * evidence. `scout-client/access/policy.ts` is the only reader.
   *
   * Flags owns the rollout in both environments: on for everyone in beta, and
   * in production off until the owner-first rollout steps target the owner,
   * then the owner's server, then everyone. This fallback mirrors those managed
   * defaults, so a provider outage in production fails closed rather than
   * opening an ingress surface, while beta and local development keep the
   * client on.
   */
  scout_client_ingestion: {
    default: false,
    overrides: [{ value: true, attributes: {}, betaOnly: true }],
  },
  scout_client_result_recovery: {
    default: false,
    overrides: [{ value: true, attributes: {}, betaOnly: true }],
  },
  /**
   * Explore in Scout Desktop, over the REST routes in
   * `scout-client/desktop/`. `authenticateDesktopExplore` is the only reader.
   *
   * On everywhere: a player opts in by pairing the desktop with the `explore`
   * scope. The flag is the kill switch; Flags turns it off for a user or
   * server, and the same answer is this fallback when the provider is down.
   */
  scout_desktop_explore_enabled: { default: true, overrides: [] },
  /**
   * The Scout Desktop coach: whether a game context a desktop turn carries may
   * reach Explore at all. `runs/start` (`scout-client/desktop/explore-run-routes.ts`)
   * reads it only for a turn that carries a context, and
   * `coach/context-policy.ts` applies it.
   *
   * On everywhere, like the desktop Explore switch it rides on: the player
   * opts in by pairing chat and choosing to send their game. The flag is the
   * kill switch; off, every section is withheld and the turn is answered
   * without it.
   */
  scout_desktop_coach: { default: true, overrides: [] },
  /**
   * Live game state on a turn the player started. Read beside
   * `scout_desktop_coach` and applied by `coach/context-policy.ts`; no value of
   * it lets live state through on a turn the player did not start.
   *
   * On everywhere: it is the Riot kill switch for
   * player-asked live answers, which Riot's published policy does not cover,
   * not a rollout gate. The content limit holds by contract whatever its
   * value: the live section has no field for anything the player cannot see.
   */
  scout_coach_live_answers: { default: true, overrides: [] },
  /**
   * Spoken coach turns (`coach/voice/turns`,
   * `scout-client/desktop/coach-voice-routes.ts`): the server transcribes one
   * finished utterance and answers it aloud. Read beside `scout_desktop_coach`;
   * either off refuses the route before any audio is read.
   *
   * On everywhere, like the coach it rides on: the player opts in on the
   * desktop before the microphone opens, and nothing is recorded until they
   * speak the wake phrase or hold the push-to-talk key. The flag is the kill
   * switch for the server's audio spend.
   */
  scout_desktop_voice: { default: true, overrides: [] },
  /**
   * Proactive coach turns: Scout Desktop's beta build asks for one when a
   * scoreboard detector fires (`coach/triggers`). Read with the other two
   * coach flags by `scout-client/desktop/coach-trigger-routes.ts`.
   *
   * Never in production. Riot's published policy prohibits unprompted alerts
   * from live game state, so production hard-disables this flag above and
   * `coach/proactive-policy.ts` refuses the route there before reading it; no
   * Flags value changes that. Beta has it on for everyone, matching Flags.
   */
  scout_coach_proactive: {
    default: false,
    overrides: [{ value: true, attributes: {}, betaOnly: true }],
  },
  /**
   * The "Hey Scout" voice assistant (`/scout join` + `/scout leave`).
   *
   * Guild-level opt-in for the beta test guild only. This is the sole
   * activation gate: it decides where the subcommands register, whether
   * `/scout join` may load the voice pipeline and start a session, and whether
   * an active session may keep capturing audio. Production's hard-disable
   * policy wins before this registry or Flags is evaluated.
   */
  voice_assistant_enabled: {
    default: false,
    overrides: [{ value: true, attributes: { server: MY_SERVER } }],
  },
};

/**
 * The overrides each flag was declared with, captured at module load.
 *
 * `FLAG_REGISTRY` is mutable module state shared by every test file in a Bun
 * process, so a test that calls `clearFlagOverrides` and stops there leaves the
 * flag switched off for everything that runs afterwards — a failure that
 * depends on file order and reads as a bug in unrelated code. `resetFlagOverrides`
 * gives a test a way to put the world back without hard-coding what the
 * defaults were.
 */
const INITIAL_FLAG_OVERRIDES = new Map<string, FlagOverride[]>(
  Object.entries(FLAG_REGISTRY).map(([name, config]) => [
    name,
    config.overrides.map((override) => ({ ...override })),
  ]),
);

// ============================================================================
// Matching Algorithm
// ============================================================================

/**
 * Calculate specificity score for an attribute match
 *
 * More specific matches (more attributes) get higher scores
 */
function calculateSpecificity(attributes: FlagAttributes): number {
  return Object.keys(attributes).filter((key) => attributes[key] !== undefined)
    .length;
}

/**
 * Check if override attributes match the query attributes
 */
function attributesMatch(
  overrideAttrs: FlagAttributes,
  queryAttrs: FlagAttributes,
): boolean {
  // All override attributes must match corresponding query attributes
  for (const [key, value] of Object.entries(overrideAttrs)) {
    if (value === undefined) {
      continue;
    }
    if (queryAttrs[key] !== value) {
      return false;
    }
  }
  return true;
}

/**
 * Find the most specific matching override
 *
 * Algorithm: Match all overrides, then return the one with highest specificity
 * Specificity = number of attributes matched
 */
function findBestMatch<T>(
  overrides: { value: T; attributes: FlagAttributes }[],
  queryAttrs: FlagAttributes,
): T | undefined {
  let bestMatch: { value: T; specificity: number } | undefined;

  for (const override of overrides) {
    if (attributesMatch(override.attributes, queryAttrs)) {
      const specificity = calculateSpecificity(override.attributes);

      if (!bestMatch || specificity > bestMatch.specificity) {
        bestMatch = { value: override.value, specificity };
      }
    }
  }

  return bestMatch?.value;
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Get an integer limit value
 *
 * Checks for overrides matching the provided attributes, falling back to default.
 * Returns the most specific matching override.
 *
 * @param name - Limit name (type-checked against registry)
 * @param attributes - Attributes to match (server, user, player, etc.)
 * @returns Limit value (number or "unlimited")
 *
 * @example
 * ```typescript
 * const limit = getLimit("player_subscriptions", { server: serverId });
 * if (count >= limit) {
 *   // Handle limit reached
 * }
 * ```
 */
export function getLimit(
  name: LimitName,
  attributes: FlagAttributes = {},
): number | "unlimited" {
  const config = LIMIT_REGISTRY[name];
  return findBestMatch(config.overrides, attributes) ?? config.default;
}

/**
 * Get a boolean flag value
 *
 * Checks for overrides matching the provided attributes, falling back to default.
 * Returns the most specific matching override.
 *
 * @param name - Flag name (type-checked against registry)
 * @param attributes - Attributes to match (server, user, player, etc.)
 * @returns Flag value (boolean)
 *
 * @example
 * ```typescript
 * const enabled = getFlag("ai_reports_enabled", { server: serverId });
 * if (enabled) {
 *   // Offer AI report editing
 * }
 * ```
 */
export function getFlag(
  name: FlagName,
  attributes: FlagAttributes = {},
): boolean {
  if (isFeatureHardDisabled(name)) {
    return false;
  }
  const config = FLAG_REGISTRY[name];
  const override: boolean | undefined = findBestMatch(
    applicableOverrides(config),
    attributes,
  );
  return override ?? config.default;
}

export async function isPolicyEnabled(
  name: PolicyFlagName,
  attributes: FlagAttributes = {},
): Promise<boolean> {
  if (isFeatureHardDisabled(name)) {
    return false;
  }
  const fallback = getFlag(name, attributes);
  const targetingKey = attributes.user ?? attributes.server ?? "scout-backend";
  const context: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) context[key] = value;
  }
  const result = await isEnabled(name, {
    default: fallback,
    targetingKey,
    attributes: context,
  });
  if (result.errorCode !== undefined && !isAbsent(result)) {
    throw new Error(
      `Feature flag "${name}" evaluation failed with ${result.errorCode}`,
    );
  }
  return result.value;
}

/**
 * Every guild a flag is switched on for, whole-guild.
 *
 * Used to decide where a guild-scoped slash command should be registered, so
 * the flag registry stays the single source of truth for "who has this?" — add
 * a second guild override and the command follows automatically.
 *
 * Only counts overrides whose *sole* attribute is `server`. A more specific
 * override such as `{ server, user }` enables the flag for one person in that
 * guild, which is not the same as the guild having the feature, and registering
 * a command for everyone there on that basis would be wrong.
 *
 * @throws if the flag defaults to true, where "which guilds" has no answer —
 * such a flag belongs on a global command, and silently returning an empty list
 * would unregister it everywhere.
 */
export function listGuildsWithFlagEnabled(name: FlagName): DiscordGuildId[] {
  return listWholeGuildOverrides(name, (value) => value);
}

/**
 * Every guild a flag carries a whole-guild override for, in **either**
 * direction.
 *
 * The superset of `listGuildsWithFlagEnabled`, and the reconciliation set for
 * guild-scoped command registration: registering is a PUT that *replaces* a
 * guild's command list, so a guild whose flag was switched off has to be
 * visited with an empty payload or Discord keeps serving the command forever.
 * Only the enabled list can say where a command belongs; only this one can say
 * where it no longer does.
 *
 * The consequence is a contract on how a guild-scoped feature is withdrawn:
 * flip its override to `value: false` rather than deleting the entry. A deleted
 * entry leaves no record that the guild was ever targeted, and nothing here or
 * in Discord can then tell that guild apart from one that never had it.
 *
 * @throws for the same reason `listGuildsWithFlagEnabled` does.
 */
export function listGuildsWithFlagDeclared(name: FlagName): DiscordGuildId[] {
  return listWholeGuildOverrides(name, () => true);
}

/**
 * Guilds named by an override whose *sole* attribute is `server` and whose
 * value the caller accepts.
 *
 * The specificity check is the point: a more specific override such as
 * `{ server, user }` enables the flag for one person in that guild, which is
 * not the same as the guild having the feature.
 */
function listWholeGuildOverrides(
  name: FlagName,
  accept: (value: boolean) => boolean,
): DiscordGuildId[] {
  if (isFeatureHardDisabled(name)) {
    return [];
  }
  const config = FLAG_REGISTRY[name];
  if (config.default) {
    throw new Error(
      `Flag "${name}" defaults to true, so it has no finite guild list`,
    );
  }

  const guilds = new Set<DiscordGuildId>();
  for (const override of applicableOverrides(config)) {
    if (!accept(override.value)) {
      continue;
    }
    const server = override.attributes.server;
    if (
      server === undefined ||
      calculateSpecificity(override.attributes) !== 1
    ) {
      continue;
    }
    guilds.add(server);
  }
  return [...guilds];
}

/**
 * Add a flag override at runtime
 *
 * Useful for dynamic overrides like enabling features for specific servers
 */
export function addFlagOverride(
  name: FlagName,
  value: boolean,
  attributes: FlagAttributes,
): void {
  const config = FLAG_REGISTRY[name];
  config.overrides.push({ value, attributes });
}

/**
 * Clear all overrides for a flag (useful for testing)
 *
 * Prefer pairing this with `resetFlagOverrides` in an `afterEach`: the registry
 * is process-wide, so a cleared flag stays cleared for every test file that
 * runs after this one.
 */
export function clearFlagOverrides(name: FlagName): void {
  const config = FLAG_REGISTRY[name];
  config.overrides.length = 0;
}

/**
 * Restore a flag's overrides to the ones it was declared with.
 *
 * For tests that need to leave the shared registry as they found it. Copies the
 * snapshot rather than handing it out, so a later `addFlagOverride` cannot
 * mutate the thing every future reset restores from.
 */
export function resetFlagOverrides(name: FlagName): void {
  const initial = INITIAL_FLAG_OVERRIDES.get(name) ?? [];
  FLAG_REGISTRY[name].overrides = initial.map((override) => ({ ...override }));
}
