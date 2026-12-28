export const DAY_MS = 86_400_000;
export const RETENTION_DEFAULTS = Object.freeze({
  graceMs: 7 * DAY_MS,
  keepMs: 30 * DAY_MS,
  quarantineMs: 7 * DAY_MS,
  maximumWatchAgeMs: 15 * 60_000,
});

export type RetentionRequester = {
  userId: string;
  owner: boolean;
  watched: boolean | null;
  observedAt: number | null;
  warningAcceptedAt: number | null;
  warningFailed: boolean;
  /** A durable lifecycle release is distinct from the current watched boolean. */
  released?: boolean;
};

export type RetentionInput = {
  now: number;
  /** Retention policy time is independent of the real observation/authority clock. */
  policyNow?: number;
  generation: number;
  decisionGeneration: number;
  owned: boolean;
  identityConfirmed: boolean;
  activePlayback: boolean;
  operationInProgress: boolean;
  requesters: readonly RetentionRequester[];
  holds: readonly { until: number | null; isPin: boolean }[];
};

export type RetentionEvaluation =
  | { state: "protected"; reason: string }
  | { state: "warning_pending"; recipients: string[] }
  | { state: "grace_period"; graceUntil: number }
  | { state: "quarantine_eligible"; graceUntil: number; purgeAfter: number };

function protectRetention(reason: string): RetentionEvaluation {
  return { state: "protected", reason };
}

export function evaluateRetention(input: RetentionInput): RetentionEvaluation {
  const policyNow = input.policyNow ?? input.now;
  if (input.generation !== input.decisionGeneration)
    return protectRetention("decision_obsolete");
  if (!(input.owned && input.identityConfirmed))
    return protectRetention("ownership_uncertain");
  if (input.activePlayback) return protectRetention("active_playback");
  if (input.operationInProgress)
    return protectRetention("operation_in_progress");
  if (
    input.holds.some(
      (hold) => hold.isPin || hold.until === null || hold.until > policyNow,
    )
  )
    return protectRetention("keep_hold");
  const requesters = input.requesters.filter(
    (requester) => !requester.owner || requester.released !== undefined,
  );
  if (requesters.length === 0)
    return protectRetention("owner_only_or_unclaimed");
  for (const requester of requesters) {
    const reason = watchProtection(requester, input.now);
    if (reason !== null) return protectRetention(reason);
  }
  const pending = requesters.filter(
    (requester) =>
      requester.warningAcceptedAt === null || requester.warningFailed,
  );
  if (pending.length > 0)
    return {
      state: "warning_pending",
      recipients: pending.map((requester) => requester.userId),
    };
  const latestWarning = Math.max(
    ...requesters.map((requester) => requester.warningAcceptedAt ?? input.now),
  );
  if (latestWarning > input.now)
    return protectRetention("warning_timestamp_invalid");
  const graceUntil = latestWarning + RETENTION_DEFAULTS.graceMs;
  return policyNow < graceUntil
    ? { state: "grace_period", graceUntil }
    : {
        state: "quarantine_eligible",
        graceUntil,
        purgeAfter: policyNow + RETENTION_DEFAULTS.quarantineMs,
      };
}

function watchProtection(
  requester: RetentionRequester,
  now: number,
): string | null {
  if (requester.watched === null || requester.observedAt === null)
    return "watch_unknown";
  if (
    requester.observedAt > now ||
    now - requester.observedAt > RETENTION_DEFAULTS.maximumWatchAgeMs
  )
    return "watch_stale";
  if (requester.released === false) return "requester_still_following";
  return requester.watched || requester.released === true
    ? null
    : "requester_unwatched";
}

export function extendKeep(now: number, existingUntil: number | null): number {
  const minimum = now + RETENTION_DEFAULTS.keepMs;
  return existingUntil === null ? minimum : Math.max(existingUntil, minimum);
}

export function evaluateQuarantinePurge(input: {
  now: number;
  quarantinedAt: number | null;
  purgeAfter: number | null;
  hasManifest: boolean;
}):
  | { status: "missing_manifest" }
  | {
      status: "grace";
      purgeAt: number;
      reason: "retention_not_due" | "quarantine_incomplete";
    }
  | { status: "purge"; purgeAt: number } {
  if (
    input.quarantinedAt === null ||
    input.purgeAfter === null ||
    !input.hasManifest
  )
    return { status: "missing_manifest" };
  const minimumPurgeAt = input.quarantinedAt + RETENTION_DEFAULTS.quarantineMs;
  const purgeAt = Math.max(input.purgeAfter, minimumPurgeAt);
  if (input.purgeAfter > input.now)
    return { status: "grace", purgeAt, reason: "retention_not_due" };
  if (input.now < minimumPurgeAt)
    return { status: "grace", purgeAt, reason: "quarantine_incomplete" };
  return { status: "purge", purgeAt };
}
