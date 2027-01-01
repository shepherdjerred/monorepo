import { z } from "zod";
import { AccountIdSchema, PlayerIdSchema } from "#src/identity/database-ids.ts";
import { PlatformRouteSchema } from "#src/identity/routes.ts";

/**
 * A Riot MatchV5 match id: the platform route the game was played on, an
 * underscore, and Riot's numeric game id (`NA1_5312279829`).
 *
 * The platform alternation is built from {@link PlatformRouteSchema} so the
 * enum stays the single source of truth: adding a platform route extends this
 * regex without a second list to forget.
 */
export type RiotMatchId = z.infer<typeof RiotMatchIdSchema>;
export const RiotMatchIdSchema = z
  .string()
  .regex(
    new RegExp(
      String.raw`^(?:${PlatformRouteSchema.options.join("|")})_\d+$`,
      "u",
    ),
  )
  .brand<"RiotMatchId">();

export type DiscordMessageId = z.infer<typeof DiscordMessageIdSchema>;
export const DiscordMessageIdSchema = z
  .string()
  .min(17)
  .max(20)
  .regex(/^\d+$/)
  .brand<"DiscordMessageId">();

export type WorkflowRunId = z.infer<typeof WorkflowRunIdSchema>;
export const WorkflowRunIdSchema = z.string().min(1).brand<"WorkflowRunId">();

/**
 * The key of one recorded request to start a Temporal Workflow.
 *
 * Distinct from the Workflow id on purpose: every V2 Workflow id derives from
 * identity alone (stage and trigger, stage and match, stage and intent key),
 * so one Workflow is requested many times over its life and each request needs
 * a key of its own. Minted by the application as a lowercase hyphenated UUID;
 * the persistence CHECK pins the same shape, which is why this is narrower
 * than a case-insensitive `z.uuid()`.
 */
export type WorkflowStartRequestId = z.infer<
  typeof WorkflowStartRequestIdSchema
>;
export const WorkflowStartRequestIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u)
  .brand<"WorkflowStartRequestId">();

export type RecoveryBatchId = z.infer<typeof RecoveryBatchIdSchema>;
export const RecoveryBatchIdSchema = z
  .string()
  .min(1)
  .brand<"RecoveryBatchId">();

export type NotificationIntentKey = z.infer<typeof NotificationIntentKeySchema>;
export const NotificationIntentKeySchema = z
  .string()
  .min(1)
  .brand<"NotificationIntentKey">();

/** An S3 object key. S3's hard limit is 1024 UTF-8 BYTES, not characters. */
export type S3ObjectKey = z.infer<typeof S3ObjectKeySchema>;
export const S3ObjectKeySchema = z
  .string()
  .min(1)
  .refine((key) => new TextEncoder().encode(key).byteLength <= 1024, {
    error: "S3 object keys are limited to 1024 UTF-8 bytes",
  })
  .brand<"S3ObjectKey">();

/** A SHA-256 digest in its canonical form: 64 lowercase hex characters. */
export type Sha256Digest = z.infer<typeof Sha256DigestSchema>;
export const Sha256DigestSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .brand<"Sha256Digest">();

/** An ISO 8601 instant with an explicit UTC or numeric offset. */
export type IsoInstant = z.infer<typeof IsoInstantSchema>;
export const IsoInstantSchema = z.iso
  .datetime({ offset: true })
  .brand<"IsoInstant">();

export type DurationSeconds = z.infer<typeof DurationSecondsSchema>;
export const DurationSecondsSchema = z
  .number()
  .int()
  .nonnegative()
  .brand<"DurationSeconds">();

/**
 * The key of a person's Scout account (`User.id`).
 *
 * It is NOT a Discord ID, even though it often looks like one. Everyone who
 * first signed in with Discord keeps their Discord ID as their account key;
 * someone without Discord has an opaque `u_` key. Code that needs to talk about
 * a Discord person takes a `DiscordAccountId`, and the two brands are never
 * interchangeable.
 */
export type ScoutUserId = z.infer<typeof ScoutUserIdSchema>;
export const ScoutUserIdSchema = z
  .string()
  .regex(/^(?:\d{17,20}|u_[0-9a-f]{32})$/u)
  .brand<"ScoutUserId">();

/**
 * A Riot account someone linked themselves, where a server's `Account` row id
 * would go. Derived from the PUUID so the same account keeps the same id, and
 * only ever resolved among the asker's own linked accounts.
 */
export const OwnAccountRefSchema = z
  .string()
  .regex(/^own_[0-9a-f]{32}$/u)
  .brand<"OwnAccountRef">();
export type OwnAccountRef = z.infer<typeof OwnAccountRefSchema>;

/** A Riot account a person may pick as theirs: a server's row, or their own. */
export const SelectableAccountIdSchema = z.union([
  AccountIdSchema,
  OwnAccountRefSchema,
]);
export type SelectableAccountId = z.infer<typeof SelectableAccountIdSchema>;

/**
 * How a signed-in person names themself in a page address when no server
 * tracks them, so they have no `Player` row. The server resolves it from the
 * session, so it is never anyone but the person asking.
 */
export const SELF_PERSON_REF = "me";

/**
 * Who a player page is about: a server's `Player` row, or the person asking.
 * Opaque on purpose. A PUUID never goes in an address, and an account Scout
 * tracks for itself will get its own id here.
 */
export const PersonRefSchema = z.union([
  PlayerIdSchema,
  z.literal(SELF_PERSON_REF),
]);
export type PersonRef = z.infer<typeof PersonRefSchema>;

/** {@link PersonRef} as rows carry it, before branding. */
export type PersonId = number | typeof SELF_PERSON_REF;

/** Row id order, with the person asking first when they have no row. */
export function comparePersonIds(left: PersonId, right: PersonId): number {
  if (left === right) return 0;
  if (left === SELF_PERSON_REF) return -1;
  if (right === SELF_PERSON_REF) return 1;
  return left - right;
}
