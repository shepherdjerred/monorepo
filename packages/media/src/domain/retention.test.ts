import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  evaluateQuarantinePurge,
  evaluateRetention,
  extendKeep,
  RETENTION_DEFAULTS,
} from "./retention.ts";
import type { RetentionInput, RetentionRequester } from "./retention.ts";

const now = 50 * DAY_MS;
const requester: RetentionRequester = {
  userId: "viewer",
  owner: false,
  watched: true,
  observedAt: now,
  warningAcceptedAt: now - 7 * DAY_MS,
  warningFailed: false,
};
const input: RetentionInput = {
  now,
  generation: 1,
  decisionGeneration: 1,
  owned: true,
  identityConfirmed: true,
  activePlayback: false,
  operationInProgress: false,
  requesters: [requester],
  holds: [],
};

describe("watched retention", () => {
  it("protects owner-only and unclaimed media instead of using vacuous every", () => {
    expect(evaluateRetention({ ...input, requesters: [] })).toEqual({
      state: "protected",
      reason: "owner_only_or_unclaimed",
    });
    expect(
      evaluateRetention({
        ...input,
        requesters: [{ ...requester, owner: true, watched: false }],
      }).state,
    ).toBe("protected");
  });
  it("excludes the owner's watch status but requires every other requester", () => {
    expect(
      evaluateRetention({
        ...input,
        requesters: [
          requester,
          { ...requester, userId: "owner", owner: true, watched: false },
        ],
      }).state,
    ).toBe("quarantine_eligible");
    expect(
      evaluateRetention({
        ...input,
        requesters: [
          requester,
          { ...requester, userId: "other", watched: false },
        ],
      }),
    ).toEqual({ state: "protected", reason: "requester_unwatched" });
  });
  it("holds uncertain and stale watch evidence", () => {
    expect(
      evaluateRetention({
        ...input,
        requesters: [{ ...requester, watched: null }],
      }).state,
    ).toBe("protected");
    expect(
      evaluateRetention({
        ...input,
        requesters: [
          {
            ...requester,
            observedAt: now - RETENTION_DEFAULTS.maximumWatchAgeMs - 1,
          },
        ],
      }),
    ).toEqual({ state: "protected", reason: "watch_stale" });
  });
  it("starts grace after the last accepted personal warning", () => {
    const result = evaluateRetention({
      ...input,
      requesters: [
        requester,
        { ...requester, userId: "other", warningAcceptedAt: now - DAY_MS },
      ],
    });
    expect(result).toEqual({
      state: "grace_period",
      graceUntil: now + 6 * DAY_MS,
    });
  });
  it("advances policy deadlines independently of real watch freshness and receipt timestamps", () => {
    const simulated = {
      ...input,
      policyNow: now + 8 * DAY_MS,
      requesters: [{ ...requester, warningAcceptedAt: now }],
    };
    expect(evaluateRetention(simulated)).toEqual({
      state: "quarantine_eligible",
      graceUntil: now + 7 * DAY_MS,
      purgeAfter: now + 15 * DAY_MS,
    });
    expect(
      evaluateRetention({
        ...simulated,
        requesters: [
          {
            ...requester,
            warningAcceptedAt: now,
            observedAt: now - RETENTION_DEFAULTS.maximumWatchAgeMs - 1,
          },
        ],
      }),
    ).toEqual({ state: "protected", reason: "watch_stale" });
    expect(
      evaluateRetention({
        ...simulated,
        requesters: [{ ...requester, warningAcceptedAt: now + 1 }],
      }),
    ).toEqual({ state: "protected", reason: "warning_timestamp_invalid" });
    expect(
      evaluateRetention({
        ...simulated,
        holds: [{ until: now + 30 * DAY_MS, isPin: false }],
      }),
    ).toEqual({ state: "protected", reason: "keep_hold" });
  });
  it("holds failed warning delivery and rejects obsolete decisions", () => {
    expect(
      evaluateRetention({
        ...input,
        requesters: [{ ...requester, warningFailed: true }],
      }),
    ).toEqual({ state: "warning_pending", recipients: ["viewer"] });
    expect(evaluateRetention({ ...input, generation: 2 })).toEqual({
      state: "protected",
      reason: "decision_obsolete",
    });
  });
  it("prevents removal during playback, publication, or a Keep hold", () => {
    expect(evaluateRetention({ ...input, activePlayback: true }).state).toBe(
      "protected",
    );
    expect(
      evaluateRetention({ ...input, operationInProgress: true }).state,
    ).toBe("protected");
    expect(
      evaluateRetention({
        ...input,
        holds: [{ until: now + DAY_MS, isPin: false }],
      }).state,
    ).toBe("protected");
    expect(
      evaluateRetention({ ...input, holds: [{ until: null, isPin: true }] })
        .state,
    ).toBe("protected");
  });
  it("extends Keep without shortening an existing extension", () => {
    expect(extendKeep(now, null)).toBe(now + 30 * DAY_MS);
    expect(extendKeep(now, now + 40 * DAY_MS)).toBe(now + 40 * DAY_MS);
  });
  it("enforces quarantine manifest, purgeAfter, and minimum quarantine window at purge", () => {
    const quarantinedAt = now - RETENTION_DEFAULTS.quarantineMs;
    const basePurge = {
      now,
      quarantinedAt,
      purgeAfter: now,
      hasManifest: true,
    };
    expect(evaluateQuarantinePurge(basePurge)).toEqual({
      status: "purge",
      purgeAt: now,
    });
    expect(evaluateQuarantinePurge({ ...basePurge, now: now - 1 })).toEqual({
      status: "grace",
      purgeAt: now,
      reason: "retention_not_due",
    });
    expect(
      evaluateQuarantinePurge({
        ...basePurge,
        quarantinedAt: now - 6 * DAY_MS,
        purgeAfter: now - DAY_MS,
      }),
    ).toEqual({
      status: "grace",
      purgeAt: now + DAY_MS,
      reason: "quarantine_incomplete",
    });
    expect(
      evaluateQuarantinePurge({
        ...basePurge,
        purgeAfter: now + 2 * DAY_MS,
      }),
    ).toEqual({
      status: "grace",
      purgeAt: now + 2 * DAY_MS,
      reason: "retention_not_due",
    });
    expect(
      evaluateQuarantinePurge({ ...basePurge, hasManifest: false }),
    ).toEqual({ status: "missing_manifest" });
    expect(
      evaluateQuarantinePurge({ ...basePurge, quarantinedAt: null }),
    ).toEqual({ status: "missing_manifest" });
    expect(evaluateQuarantinePurge({ ...basePurge, purgeAfter: null })).toEqual(
      { status: "missing_manifest" },
    );
  });
});
