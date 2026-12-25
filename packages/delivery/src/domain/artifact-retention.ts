import {
  RETENTION_MINIMUM_AGE_DAYS,
  RETENTION_REASONS,
  RETENTION_URI_PREFIX,
  type ArtifactRetentionDecision,
  type EvaluateArtifactRetention,
  type RetentionObject,
  type RetentionReason,
  type RetentionTotal,
  type RetentionVerdict,
} from "#shared/artifact-retention-contract.ts";

/** Every artifact row naming one archive URI, folded together. */
export type ArchiveReference = {
  uri: string;
  digests: readonly string[];
  stores: readonly string[];
  /** When the newest artifact row naming this URI was registered. */
  registeredAt: Date;
  reasons: readonly RetentionReason[];
};

const DAY_MS = 86_400_000;
/** Allows for clock skew between the lister and the database. */
const LISTING_SKEW_MS = 10 * 60_000;
const BLOCK_SAMPLES = 5;
/**
 * Each producer writes content-addressed keys under its own prefix. A key of
 * any other shape has an owner this model does not know.
 */
const ARCHIVE_KEY =
  /^(?:sites\/[^/]+|tofu|trmnl-plugins|npm|sources)\/(?:[^/]+\/)*([a-f0-9]{64})\.(?:json|tar|tgz|tar\.gz)$/u;
/** Only site archives are stored compressed. */
const COMPRESSED_SITE_KEY = /^sites\/[^/]+\/([a-f0-9]{64})\.tar\.zst$/u;

function keyDigest(key: string): string | undefined {
  return (ARCHIVE_KEY.exec(key) ?? COMPRESSED_SITE_KEY.exec(key))?.[1];
}

function prefixOf(key: string): string {
  const [top = "", second = ""] = key.split("/");
  return top === "sites" ? `${top}/${second}` : top;
}

/** Collects refusals, keeping the response bounded however many there are. */
class Blockers {
  readonly #found = new Map<string, { count: number; samples: string[] }>();
  add(kind: string, sample: string) {
    const entry = this.#found.get(kind) ?? { count: 0, samples: [] };
    entry.count += 1;
    if (entry.samples.length < BLOCK_SAMPLES) entry.samples.push(sample);
    this.#found.set(kind, entry);
  }
  messages(): string[] {
    return [...this.#found].map(
      ([kind, { count, samples }]) =>
        `${kind} (${String(count)}): ${samples.join(", ")}`,
    );
  }
}

/** References by object key; anything unreadable is a blocker, never a guess. */
function referencesByKey(
  references: readonly ArchiveReference[],
  blockers: Blockers,
): Map<string, ArchiveReference> {
  const byKey = new Map<string, ArchiveReference>();
  for (const reference of references) {
    const key = reference.uri.startsWith(RETENTION_URI_PREFIX)
      ? reference.uri.slice(RETENTION_URI_PREFIX.length)
      : undefined;
    const digest = key === undefined ? undefined : keyDigest(key);
    if (key === undefined || digest === undefined) {
      blockers.add("Unparseable registered archive URI", reference.uri);
      continue;
    }
    if (reference.digests.some((value) => value !== `sha256:${digest}`))
      blockers.add("Registered digest differs from its key", key);
    if (reference.stores.some((store) => store !== "delivery-artifacts"))
      blockers.add("Registered store differs from its URI", key);
    byKey.set(key, reference);
  }
  return byKey;
}

function verdictOf(
  object: RetentionObject,
  reference: ArchiveReference | undefined,
  youngestDeletable: number,
): RetentionVerdict {
  const reasons = reference?.reasons ?? [];
  const reason = RETENTION_REASONS.find((value) => reasons.includes(value));
  if (reason !== undefined) return reason;
  if (Date.parse(object.lastModified) >= youngestDeletable) return "too-young";
  return reference === undefined
    ? "candidate-unregistered"
    : "candidate-unreferenced";
}

function requireCompleteListing(
  listed: ReadonlySet<string>,
  references: ReadonlyMap<string, ArchiveReference>,
  listingStartedAt: string,
  blockers: Blockers,
) {
  // An archive registered after the listing began may legitimately be absent.
  const before = Date.parse(listingStartedAt) - LISTING_SKEW_MS;
  for (const [key, reference] of references)
    if (
      reference.reasons.length > 0 &&
      reference.registeredAt.getTime() < before &&
      !listed.has(key)
    )
      blockers.add("Referenced archive is missing from the listing", key);
}

/**
 * Which archives nothing can still select or roll back to. An object is
 * deletable only when every artifact row naming it is unreferenced and it is
 * past the minimum age; one untrustworthy input makes nothing deletable.
 */
export function decideArtifactRetention(input: {
  request: EvaluateArtifactRetention;
  references: readonly ArchiveReference[];
  evaluatedAt: Date;
  /** Undefined when the configured window could not be read. */
  rollbackWindowDays: number | undefined;
}): ArtifactRetentionDecision {
  const { request, evaluatedAt, rollbackWindowDays } = input;
  const blockers = new Blockers();
  if (rollbackWindowDays === undefined)
    blockers.add("Unreadable configuration", "delivery-rollback-window-days");
  const references = referencesByKey(input.references, blockers);
  const youngestDeletable =
    evaluatedAt.getTime() - RETENTION_MINIMUM_AGE_DAYS * DAY_MS;
  const listed = new Set<string>();
  const totals = new Map<string, RetentionTotal>();
  const candidates: RetentionObject[] = [];
  for (const object of request.objects) {
    if (keyDigest(object.key) === undefined) {
      blockers.add("Unknown object key", object.key);
      continue;
    }
    if (listed.has(object.key)) {
      blockers.add("Object listed twice", object.key);
      continue;
    }
    listed.add(object.key);
    const verdict = verdictOf(
      object,
      references.get(object.key),
      youngestDeletable,
    );
    if (
      verdict === "candidate-unreferenced" ||
      verdict === "candidate-unregistered"
    )
      candidates.push(object);
    const prefix = prefixOf(object.key);
    const total = totals.get(`${prefix} ${verdict}`) ?? {
      prefix,
      verdict,
      objects: 0,
      bytes: 0,
    };
    total.objects += 1;
    total.bytes += object.size;
    totals.set(`${prefix} ${verdict}`, total);
  }
  if (request.scope === "inventory")
    requireCompleteListing(
      listed,
      references,
      request.listingStartedAt,
      blockers,
    );
  const blocked = blockers.messages();
  return {
    evaluatedAt: evaluatedAt.toISOString(),
    minimumAgeDays: RETENTION_MINIMUM_AGE_DAYS,
    rollbackWindowDays: rollbackWindowDays ?? null,
    blocked,
    candidates:
      blocked.length > 0
        ? []
        : candidates.toSorted(
            (a, b) =>
              Date.parse(a.lastModified) - Date.parse(b.lastModified) ||
              a.key.localeCompare(b.key),
          ),
    totals: [...totals.values()].toSorted(
      (a, b) =>
        a.prefix.localeCompare(b.prefix) || a.verdict.localeCompare(b.verdict),
    ),
  };
}
