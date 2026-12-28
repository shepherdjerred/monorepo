import { z } from "zod";
import type { ManagedVariantFlagKey } from "./managed-flag-keys.generated.ts";
import {
  CodeReviewSettingsSchema,
  ExploreQuotaLimitsSchema,
  ExploreSpendPolicySchema,
  MailSettingsSchema,
  MergeTrainSettingsSchema,
  PhotonOwnersSchema,
  PromotionSettingsSchema,
  RedditOutreachSettingsSchema,
  SemanticVersionSchema,
  STORM_SEASONS,
} from "./flag-value-settings.ts";
import {
  commaListSchema,
  EmailSchema,
  jsonSchemaForSpec,
  MailboxSchema,
  modelIdFor,
  SnowflakeSchema,
  variantJson,
  variantNumber,
  variantString,
  type VariantEncoding,
  type VariantValueIssue,
  type VariantValueSpec,
  type VariantValueValidation,
} from "./flag-value-spec.ts";

const NonEmptyStringListSchema = z.array(z.string().min(1));
const PositiveIntSchema = z.number().int().positive();
const NonNegativeIntSchema = z.number().int().nonnegative();
/*
 * Model-id flags, tagged with the llm-models route each consumer resolves:
 * `runtime.languageModel(id, ["tools"])` for tool-loop agents,
 * `generateValidatedObject` (language + structuredOutputs) for extraction,
 * `runtime.decide` for decisions, `createCodexConfig` or the Claude Agent SDK
 * for agent chat.
 */
const TOOL_LANGUAGE_MODEL = modelIdFor({
  kind: "native",
  endpoint: "language",
  requires: ["tools"],
});
const STRUCTURED_LANGUAGE_MODEL = modelIdFor({
  kind: "native",
  endpoint: "language",
  requires: ["structuredOutputs"],
});
const DECISIONS_MODEL = modelIdFor({ kind: "native", endpoint: "decisions" });
const CODEX_MODEL = modelIdFor({ kind: "codexSdk" });
const CLAUDE_AGENT_MODEL = modelIdFor({ kind: "claudeAgentSdk" });
const PlexSectionIdSchema = z.string().regex(/^[1-9]\d*$/u);

/**
 * The decoded type of every managed variant flag, keyed by flag key. This is
 * the single source of truth: the Flags server rejects writes that fail it,
 * drift reports live values that fail it, consumers read through
 * `flagValueSchema(key)`, and `flag-value-schemas.generated.json` exports it
 * as JSON Schema for editors.
 *
 * Each entry mirrors the consumer schema that reads the key (see the package
 * README for the tightenings applied where consumers were looser).
 */
export const flagValueSchemas = {
  // delivery (`delivery/src/infrastructure/config.ts`)
  "delivery-enrichment-sources": variantJson(NonEmptyStringListSchema),
  "delivery-operator-logins": variantJson(NonEmptyStringListSchema),
  "delivery-executor-concurrency": variantNumber(
    z.number().int().min(1).max(64),
  ),
  "delivery-lease-seconds": variantNumber(z.number().int().min(60).max(7200)),
  "delivery-rollback-window-days": variantNumber(
    z.number().int().min(14).max(365),
  ),

  // media (`media/src/infrastructure/config.ts`)
  "media-shared-discord-channel-id": variantString(
    z.union([z.literal("disabled"), SnowflakeSchema]),
  ),
  "media-session-lifetime-ms": variantNumber(
    z
      .number()
      .int()
      .min(60_000)
      .max(7 * 86_400_000),
  ),
  "media-email-sender": variantString(EmailSchema),
  "media-permitted-movie-section-id": variantString(PlexSectionIdSchema),
  "media-permitted-tv-section-id": variantString(PlexSectionIdSchema),
  "media-keep-days": variantNumber(z.number().int().min(1).max(365)),
  "media-artwork-cache-max-bytes": variantNumber(
    z
      .number()
      .int()
      .min(64 * 1024 * 1024)
      .max(1024 * 1024 * 1024 * 1024),
  ),

  // tracker (`tracker/src/infrastructure/config.ts`)
  "tracker-attachment-max-bytes": variantNumber(
    z
      .number()
      .int()
      .positive()
      .max(100 * 1024 * 1024),
  ),

  // artifacts (`artifacts/src/infrastructure/config.ts`)
  "artifacts-max-file-bytes": variantNumber(
    z
      .number()
      .int()
      .positive()
      .max(4 * 1024 * 1024 * 1024),
  ),
  "artifacts-max-version-bytes": variantNumber(
    z
      .number()
      .int()
      .positive()
      .max(16 * 1024 * 1024 * 1024),
  ),
  "artifacts-max-files": variantNumber(z.number().int().positive().max(10_000)),
  "artifacts-feedback-settle-seconds": variantNumber(
    z.number().min(0).max(600),
  ),
  "artifacts-delivery-orphan-minutes": variantNumber(
    z.number().int().positive().max(10_080),
  ),
  "artifacts-board-idle-days": variantNumber(
    z.number().int().positive().max(3650),
  ),
  "artifacts-archive-grace-days": variantNumber(
    z.number().int().min(0).max(3650),
  ),
  "artifacts-upload-ttl-hours": variantNumber(
    z.number().int().positive().max(720),
  ),
  "artifacts-blob-grace-hours": variantNumber(
    z.number().int().positive().max(720),
  ),
  "artifacts-event-retention-days": variantNumber(
    z.number().int().positive().max(3650),
  ),

  // storm forum (`storm-forum/src/config.ts`)
  "storm-forum-season": variantString(z.enum(STORM_SEASONS)),

  // storm-stats (`storm-stats/src/server/config.ts`)
  "storm-stats-staff-retention-mode": variantString(
    z.enum(["off", "report", "delete"]),
  ),

  // scout (`scout-for-lol/packages/backend/src/config/dynamic.ts`)
  /** Empty denies every guild deliberately. */
  "explore-guild-allowlist": variantString(
    z.union([
      z.literal(""),
      commaListSchema(
        String.raw`\d{1,25}`,
        "Expected comma-separated guild ids, or empty to deny every guild",
      ),
    ]),
  ),
  "llm-daily-token-budget": variantNumber(PositiveIntSchema),
  "llm-hourly-token-budget": variantNumber(PositiveIntSchema),
  "scout-explore-model": variantString(
    modelIdFor({
      kind: "native",
      endpoint: "language",
      requires: ["tools", "imageInput"],
    }),
  ),
  "scout-explore-quota-limits": variantJson(ExploreQuotaLimitsSchema),
  "scout-explore-spend-policy": variantJson(ExploreSpendPolicySchema),
  "scout-feature-tip-cooldown-hours": variantNumber(PositiveIntSchema),
  "scout-client-end-of-game-deadline-seconds": variantNumber(
    z.number().int().positive().max(3600),
  ),
  "scout-client-minimum-version": variantString(SemanticVersionSchema),
  "scout-feature-tip-percent": variantNumber(z.number().int().min(0).max(100)),
  "scout-report-ai-model": variantString(TOOL_LANGUAGE_MODEL),
  "scout-riot-budget-mode": variantString(z.enum(["observe", "enforce"])),
  "scout-participant-crawl-daily-match-budget": variantNumber(
    z.number().int().nonnegative().max(1_000_000),
  ),
  /** A fraction of each Riot window; the ledger clamps it to 0.85. */
  "scout-participant-crawl-utilisation-target": variantNumber(
    z.number().min(0).max(1),
  ),

  // starlight-karma-bot (`starlight-karma-bot/src/config.ts`)
  /** Empty means no admin is configured. */
  "karma-admin-user-id": variantString(
    z.union([z.literal(""), SnowflakeSchema]),
  ),
  "karma-emoji": variantString(
    z.string().regex(/^\S+$/u, "Expected one emoji or emoji id"),
  ),

  // alert-dashboard (`alert-dashboard/src/infrastructure/digest-flag.ts`)
  "alert-dashboard-incident-email-from": variantString(MailboxSchema),
  "alert-dashboard-incident-email-to": variantString(EmailSchema),
  "alert-dashboard-digest-email-from": variantString(MailboxSchema),
  "alert-dashboard-digest-email-to": variantString(EmailSchema),

  // incidents, a Hub module (`incidents/src/infrastructure/flags.ts`)
  /** 0 lets anyone take command at once; a day is the longest sensible wait. */
  "alert-dashboard-incidents-takeover-grace-seconds": variantNumber(
    z.number().int().min(0).max(86_400),
  ),
  /** Long enough to start a worktree and agent session, short enough to retry. */
  "alert-dashboard-incidents-dispatch-lease-seconds": variantNumber(
    z.number().int().min(30).max(3600),
  ),
  /**
   * The dispatcher resolves `"auto"` via LLM Gateway quota ranking or passes an
   * explicit provider to `herdr-new-worktree`, which can only launch the
   * profiles in its `PROFILE_COMMAND` table
   * (`dotfiles/bin/herdr_new_worktree_core.ts`); any other value would lease
   * command to a session that can never start.
   */
  "alert-dashboard-incidents-takeover-provider": variantString(
    z.enum(["auto", "claude-code", "codex", "antigravity", "grok", "muse"]),
  ),
  /** Commander launch profile tier; the dispatcher maps it to a per-provider flagship model. */
  "alert-dashboard-incidents-takeover-model-tier": variantString(
    z.enum(["flagship"]),
  ),
  /** Reasoning effort the spawned commander session runs at. */
  "alert-dashboard-incidents-takeover-effort": variantString(
    z.enum(["low", "medium", "high", "xhigh", "max"]),
  ),

  // merge queue, a Hub module (`merge/src/*`, deployment `alert-dashboard/prod`)
  "merge-train-settings": variantJson(MergeTrainSettingsSchema),

  // temporal reports (`temporal/src/config/mail.ts`)
  "temporal-email-recipient": variantString(EmailSchema),
  "temporal-email-sender": variantString(MailboxSchema),

  // storm brain (`storm-brain/src/config.ts`)
  "storm-brain-decisions-model": variantString(DECISIONS_MODEL),
  "storm-brain-model": variantString(STRUCTURED_LANGUAGE_MODEL),

  // streambot (`streambot/src/config/dynamic.ts`, `media-features.ts`)
  "streambot-idle-timeout-seconds": variantNumber(PositiveIntSchema),
  "streambot-live-buffer-ms": variantNumber(
    z.number().int().min(500).max(10_000),
  ),
  "streambot-player-card-repost-after-messages":
    variantNumber(NonNegativeIntSchema),
  "streambot-player-card-tick-ms": variantNumber(NonNegativeIntSchema),
  "streambot-reconnect-delay-seconds": variantNumber(PositiveIntSchema),
  "streambot-reconnect-max-attempts": variantNumber(PositiveIntSchema),
  "streambot-subtitle-languages": variantString(
    commaListSchema("[A-Za-z0-9-]+", "Expected comma-separated language tags"),
  ),
  "streambot-music-search-provider": variantString(
    z.enum(["youtube-music", "musicbrainz"]),
  ),

  // temporal agent chat (`temporal/src/config/agent-chat.ts`, `imessage.ts`, `photon.ts`)
  "temporal-agent-chat-discord-claude-default-model":
    variantString(CLAUDE_AGENT_MODEL),
  "temporal-agent-chat-discord-codex-default-model": variantString(CODEX_MODEL),
  "temporal-agent-chat-imessage-claude-model":
    variantString(CLAUDE_AGENT_MODEL),
  "temporal-agent-chat-imessage-codex-model": variantString(CODEX_MODEL),
  "temporal-agent-chat-photon-owners": variantString(PhotonOwnersSchema),

  // temporal workers (`temporal/src/config/*.ts`)
  "woodpecker-log-retention-days": variantNumber(
    z.number().int().min(30).max(3650),
  ),
  "seaweedfs-lifecycle-enforcer-mode": variantString(
    z.enum(["report", "delete"]),
  ),
  "seaweedfs-lifecycle-enforcer-max-deletes": variantNumber(
    z.number().int().min(1).max(1_000_000),
  ),
  "seaweedfs-lifecycle-enforcer-buckets": variantString(
    z.union([
      z.literal("*"),
      commaListSchema(
        "[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]",
        "Expected comma-separated bucket names, or * for every bucket",
      ),
    ]),
  ),
  "delivery-artifact-retention-mode": variantString(
    z.enum(["report", "delete"]),
  ),
  // The ceiling keeps one run's candidate list inside a Temporal payload.
  "delivery-artifact-retention-max-deletes": variantNumber(
    z.number().int().min(1).max(2000),
  ),
  "delivery-artifact-retention-max-delete-bytes": variantNumber(
    z.number().int().min(1).max(1_000_000_000_000),
  ),
  "the-storm-promotion-settings": variantJson(PromotionSettingsSchema),
  "the-storm-reddit-outreach-settings": variantJson(
    RedditOutreachSettingsSchema,
  ),
  "temporal-code-review-settings": variantJson(CodeReviewSettingsSchema),

  // mail (`mail/src/server/config.ts`)
  "mail-settings": variantJson(MailSettingsSchema),

  // analytics (`analytics/src/infrastructure/config.ts`)
  "analytics-daily-row-limit": variantNumber(PositiveIntSchema),

  // experiments (`experiments/src/bootstrap.ts`)
  "experiments-operator-logins": variantString(
    commaListSchema(
      String.raw`[^,\s]+`,
      "Expected comma-separated operator logins",
    ),
  ),

  // browser (`browser/src/server/cluster-flags.ts`)
  "browser-idpi-block-mode": variantString(
    z.enum(["untrusted-external", "strict-all", "wrap-only"]),
  ),
  "browser-pool-max-ephemeral-contexts": variantNumber(
    z.number().int().min(1).max(64),
  ),
  "browser-pool-max-persistent-browsers": variantNumber(
    z.number().int().min(1).max(16),
  ),

  // orange (`orange/src/config.ts`)
  "orange-login-allowlist": variantJson(NonEmptyStringListSchema),

  // antispam (`antispam/src/config.ts`)
  "antispam-mode": variantString(z.enum(["shadow", "active"])),
  "antispam-tier1-model": variantString(STRUCTURED_LANGUAGE_MODEL),
  "antispam-tier2-model": variantString(STRUCTURED_LANGUAGE_MODEL),
  "antispam-confidence-threshold": variantNumber(z.number().min(0.5).max(0.99)),
} as const satisfies Record<ManagedVariantFlagKey, VariantValueSpec>;

type FlagValueSchemas = typeof flagValueSchemas;

/** The decoded value type of a managed variant flag. */
export type FlagValueOf<K extends ManagedVariantFlagKey> =
  K extends ManagedVariantFlagKey
    ? FlagValueSchemas[K] extends VariantValueSpec<infer O>
      ? O
      : never
    : never;
/** What `encodeVariantValue` accepts for a key (object defaults may be omitted). */
export type FlagValueInputOf<K extends ManagedVariantFlagKey> =
  K extends ManagedVariantFlagKey
    ? FlagValueSchemas[K] extends {
        readonly encode: (value: infer I) => unknown;
      }
      ? I
      : never
    : never;

/**
 * The registry viewed as a homomorphic mapped type, so indexing it with a
 * generic key yields that key's precise codec rather than a union.
 */
const codecs: {
  readonly [K in ManagedVariantFlagKey]: VariantValueSpec<
    FlagValueOf<K>,
    FlagValueInputOf<K>
  >;
} = flagValueSchemas;

/** Thrown by `decodeVariantValue` and `encodeVariantValue` with every issue found. */
export class VariantValueError extends Error {
  constructor(
    readonly key: ManagedVariantFlagKey,
    readonly issues: readonly VariantValueIssue[],
  ) {
    super(
      `invalid value for flag "${key}": ${issues
        .map((issue) =>
          issue.path === "" ? issue.message : `${issue.path}: ${issue.message}`,
        )
        .join("; ")}`,
    );
    this.name = "VariantValueError";
  }
}

/** Decodes a stored variant string into its typed value, or throws `VariantValueError`. */
export function decodeVariantValue<K extends ManagedVariantFlagKey>(
  key: K,
  raw: string,
): FlagValueOf<K> {
  const decoded = codecs[key].decode(raw);
  if (!decoded.ok) throw new VariantValueError(key, decoded.issues);
  return decoded.value;
}

/** Encodes a typed value as its canonical wire string, or throws `VariantValueError`. */
export function encodeVariantValue<K extends ManagedVariantFlagKey>(
  key: K,
  value: FlagValueInputOf<K>,
): string {
  const encoded = codecs[key].encode(value);
  if (!encoded.ok) throw new VariantValueError(key, encoded.issues);
  return encoded.raw;
}

/** Checks a stored variant string against its key's schema without throwing. */
export function validateVariantValue(
  key: ManagedVariantFlagKey,
  raw: string,
): VariantValueValidation {
  const decoded = codecs[key].decode(raw);
  return decoded.ok ? { ok: true } : { ok: false, issues: decoded.issues };
}

/**
 * The schema a consumer's `defineConfig` entry uses for a variant key. It
 * accepts what config layers hand the key today — the string for `string`
 * keys; a number or decimal string for `number` keys; JSON text or an
 * already-decoded value for `json` keys — and outputs the validated decoded
 * value, so `schema: StringListSchema` becomes
 * `schema: flagValueSchema("delivery-operator-logins")` unchanged.
 */
export function flagValueSchema<K extends ManagedVariantFlagKey>(
  key: K,
): z.ZodType<FlagValueOf<K>> {
  return codecs[key].consumerSchema();
}

/** The `createFlagConfigSource` `kinds` entry for a variant key. */
export function flagValueKind(key: ManagedVariantFlagKey): "string" | "number" {
  return flagValueSchemas[key].encoding === "number" ? "number" : "string";
}

/** The wire encoding of a variant key. */
export function flagValueEncoding(key: ManagedVariantFlagKey): VariantEncoding {
  return flagValueSchemas[key].encoding;
}

export type FlagValueJsonSchemaEntry = {
  readonly encoding: VariantEncoding;
  readonly schema: Record<string, unknown>;
};

/** Every key's encoding and decoded-value JSON Schema, sorted by key. */
export function flagValueJsonSchemas(): Record<
  string,
  FlagValueJsonSchemaEntry
> {
  return Object.fromEntries(
    Object.entries(flagValueSchemas)
      .toSorted(([left], [right]) => (left < right ? -1 : 1))
      .map(([key, spec]) => [
        key,
        { encoding: spec.encoding, schema: jsonSchemaForSpec(spec) },
      ]),
  );
}
