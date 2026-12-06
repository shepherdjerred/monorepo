import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import type { DiscordGuildId } from "@scout-for-lol/data";
import type {
  NotificationIntentKind,
  MatchNotificationIntentKind,
} from "@scout-for-lol/domain/notifications/intent.ts";
import configuration from "#src/configuration.ts";
import { readVerifiedRawObjectBytes } from "#src/report-store/s3-raw-source.ts";
import { createS3Client } from "#src/storage/s3-client.ts";
import { UndeliverableContentError } from "#src/temporal/notification/undeliverable-content.ts";
import {
  readNotificationArtifact,
  type ScoutAttestedObject,
  type ScoutNotificationRenderEvidence,
} from "#src/temporal/notification-lane/notification-receipts.ts";

/**
 * The attested notification artifact, read back for the send that delivers it.
 *
 * This is the consuming half of the render/deliver split. The render Activity
 * commits this match's image on the background queue and attests to it with a
 * receipt naming the object key, its SHA-256 digest and its size; the delivery
 * Activity, on the realtime queue and in another process, has nothing but
 * that receipt to find the bytes by. Reading them back here — and proving they
 * are the bytes the receipt names — is what lets a send attach exactly what
 * was attested rather than re-rendering and hoping the two agree.
 *
 * ## One reader per kind
 *
 * What a receipt may attest is decided by the kind of intent it was rendered
 * for: a post-match report is a `report`, a game-start announcement is an
 * `image` or `none` for a queue the loading screen cannot draw. So there is
 * a reader per kind, each returning only the shapes its kind can deliver,
 * and a receipt found under a kind's own receipt kind attesting anything else
 * is a {@link MalformedRenderReceiptError}: persisted data that violates the
 * contract between the render and the send. That is deterministic — the same
 * row parses the same way on every read — so the delivery treats it as
 * terminal rather than returning the intent to `ready` to re-drive the same
 * corrupt receipt every attempt.
 *
 * ## The three outcomes of a read
 *
 * A receipt that does not exist is a broken contract: the notification
 * Workflow renders before it opens its send loop, so a send with no receipt
 * to read is a send the Workflow never asked for in that order. It throws a
 * plain error, and the delivery Activity's pre-send boundary reports it as a
 * definite, retryable non-send.
 *
 * A receipt whose object is gone or whose bytes hash differently is a FACT
 * about storage, and {@link readVerifiedRawObjectBytes} says so with an
 * `ArchivedObjectUnusableError`: no retry changes it, and the delivery treats
 * it as terminal. A transport failure on the read establishes nothing about
 * the object and propagates untouched, which keeps it retryable.
 */

/**
 * A render receipt that cannot be honoured, for a reason no retry changes.
 *
 * Both subclasses are statements about PERSISTED evidence: the same row parses
 * the same way on every read, so returning the intent to `ready` would re-drive
 * the violation every sweep forever.
 */
export abstract class RenderReceiptViolationError extends UndeliverableContentError {
  abstract readonly riotMatchId: RiotMatchId;
}

/** The receipt attests a shape its own kind of notification cannot deliver. */
export class MalformedRenderReceiptError extends RenderReceiptViolationError {
  readonly riotMatchId: RiotMatchId;
  readonly kind: NotificationIntentKind;
  readonly attested: ScoutNotificationRenderEvidence["artifact"];

  constructor(args: {
    riotMatchId: RiotMatchId;
    kind: NotificationIntentKind;
    evidence: ScoutNotificationRenderEvidence;
    expected: string;
  }) {
    super(
      `The ${args.kind} render receipt for ${args.riotMatchId} attests ${describeEvidence(args.evidence)}, which a ${args.kind} notification cannot deliver; it must attest ${args.expected}`,
    );
    this.name = "MalformedRenderReceiptError";
    this.riotMatchId = args.riotMatchId;
    this.kind = args.kind;
    this.attested = args.evidence.artifact;
  }
}

/**
 * The receipt's two claims about one object disagree with each other.
 *
 * SHA-256 covers length, so bytes that match the digest and not the attested
 * size mean the RECEIPT is self-contradictory — the writer recorded a digest
 * and a size that never described the same object. That is a defect in what
 * was persisted, not in what is stored: the object is intact and re-reading it
 * produces the same contradiction, so this is terminal rather than retryable.
 */
export class InconsistentAttestedObjectError extends RenderReceiptViolationError {
  readonly riotMatchId: RiotMatchId;
  readonly objectKey: string;

  constructor(args: {
    riotMatchId: RiotMatchId;
    objectKey: string;
    attestedBytes: number;
    readBytes: number;
  }) {
    super(
      `The artifact ${args.objectKey} for ${args.riotMatchId} matched its digest but not its attested size (${String(args.readBytes)} bytes read, ${String(args.attestedBytes)} attested), so the receipt contradicts itself`,
    );
    this.name = "InconsistentAttestedObjectError";
    this.riotMatchId = args.riotMatchId;
    this.objectKey = args.objectKey;
  }
}

function describeEvidence(evidence: ScoutNotificationRenderEvidence): string {
  return evidence.artifact === "none"
    ? `no artifact (${evidence.reason})`
    : `a ${evidence.artifact}`;
}

/** The text-only notice a post-match intent delivers for an unsupported queue. */
export type ScoutAttestedUnsupportedQueueNotice = {
  readonly evidence: Extract<
    ScoutNotificationRenderEvidence,
    { artifact: "unsupported-queue" }
  >;
};

/** A post-match intent delivers a report, or the notice for an unsupported queue. */
export type ScoutAttestedPostmatchArtifact =
  | ScoutAttestedReportArtifact
  | ScoutAttestedUnsupportedQueueNotice;

/** The post-match report the render attested, bytes verified. */
export type ScoutAttestedReportArtifact = {
  readonly image: Uint8Array;
  readonly evidence: Extract<
    ScoutNotificationRenderEvidence,
    { artifact: "report" }
  >;
};

/** The loading screen the render attested, or its honest absence. */
export type ScoutAttestedPrematchArtifact =
  | {
      readonly artifact: "image";
      readonly bytes: Uint8Array;
      readonly evidence: Extract<
        ScoutNotificationRenderEvidence,
        { artifact: "image" }
      >;
    }
  | {
      readonly artifact: "none";
      readonly evidence: Extract<
        ScoutNotificationRenderEvidence,
        { artifact: "none" }
      >;
    };

async function requireRenderEvidence(
  riotMatchId: RiotMatchId,
  kind: MatchNotificationIntentKind,
  presentation?: { guildId: DiscordGuildId; clashEnabled: boolean },
): Promise<ScoutNotificationRenderEvidence> {
  const evidence = await readNotificationArtifact(
    riotMatchId,
    kind,
    presentation,
  );
  if (evidence === null) {
    throw new Error(
      `No ${kind} render receipt stands for ${riotMatchId}, so there is no attested artifact for this send to deliver; the Workflow renders before it sends`,
    );
  }
  return evidence;
}

/** One attested object's bytes, proven against both claims the receipt makes. */
async function readAttestedObject(
  riotMatchId: RiotMatchId,
  attested: ScoutAttestedObject,
  abortSignal: AbortSignal,
): Promise<Uint8Array> {
  const bucket = configuration.s3BucketName;
  if (bucket === undefined) {
    // A receipt stands but this process cannot reach the store it names. A
    // misconfiguration rather than a fact about the artifact, so it is not
    // an `ArchivedObjectUnusableError`.
    throw new Error(
      `A render receipt stands for ${riotMatchId} but no S3 bucket is configured, so the artifact it attests to cannot be read back`,
    );
  }
  const bytes = await readVerifiedRawObjectBytes({
    client: createS3Client(),
    bucket,
    key: attested.objectKey,
    expectedDigest: attested.digest,
    options: { abortSignal },
  });
  if (bytes.byteLength !== attested.bytes) {
    // Unreachable once the digest matched — SHA-256 covers the length — but
    // the receipt makes two claims and a reader that checked one of them
    // would be trusting the other. Typed, because a plain error here would be
    // laundered into a retryable failure by the delivery's pre-send boundary
    // and re-drive this same deterministic contradiction every sweep.
    throw new InconsistentAttestedObjectError({
      riotMatchId,
      objectKey: attested.objectKey,
      attestedBytes: attested.bytes,
      readBytes: bytes.byteLength,
    });
  }
  return bytes;
}

export async function readAttestedPostmatchArtifact(
  riotMatchId: RiotMatchId,
  abortSignal: AbortSignal,
): Promise<ScoutAttestedPostmatchArtifact> {
  const evidence = await requireRenderEvidence(riotMatchId, "postmatch");
  if (evidence.artifact === "unsupported-queue") {
    return { evidence };
  }
  if (evidence.artifact !== "report") {
    throw new MalformedRenderReceiptError({
      riotMatchId,
      kind: "postmatch",
      evidence,
      expected: "a report, or the notice for an unsupported queue",
    });
  }
  const image = await readAttestedObject(
    riotMatchId,
    evidence.image,
    abortSignal,
  );
  return { image, evidence };
}

export async function readAttestedPrematchArtifact(
  riotMatchId: RiotMatchId,
  abortSignal: AbortSignal,
  presentation?: { guildId: DiscordGuildId; clashEnabled: boolean },
): Promise<ScoutAttestedPrematchArtifact> {
  const evidence = await requireRenderEvidence(
    riotMatchId,
    "prematch",
    presentation,
  );
  if (evidence.artifact === "image") {
    const bytes = await readAttestedObject(riotMatchId, evidence, abortSignal);
    return { artifact: "image", bytes, evidence };
  }
  if (evidence.artifact === "none" && evidence.reason === "unsupported-queue") {
    return { artifact: "none", evidence };
  }
  throw new MalformedRenderReceiptError({
    riotMatchId,
    kind: "prematch",
    evidence,
    expected: "a loading screen, or no artifact for an unsupported queue",
  });
}
