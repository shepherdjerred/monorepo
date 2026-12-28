import { describe, expect, test } from "vitest";
import {
  needsOwnerReview,
  ownerInterventionKey,
} from "./intervention-policy.ts";
import { playbackReadyForNotification } from "./readiness.ts";

describe("ownerInterventionKey stability", () => {
  test("produces the same key regardless of item order, duplicates, or generations", () => {
    const operation = {
      kind: "reconcile_media",
      targetId: "media-1",
      status: "reconciling" as const,
      result: { reason: "torrent_ownership_conflict" },
    };
    const first = ownerInterventionKey(operation, {
      items: [{ mediaId: "media-b" }, { mediaId: "media-a" }],
    });
    const retried = ownerInterventionKey(operation, {
      items: [
        { mediaId: "media-a" },
        { mediaId: "media-b" },
        { mediaId: "media-a" },
      ],
    });
    expect(first).toBe(retried);
    expect(first.startsWith("owner-reconciliation:")).toBe(true);
  });

  test("separates distinct operation kinds and reasons", () => {
    const base = {
      kind: "retain_media",
      targetId: "media-1",
      status: "reconciling" as const,
      result: { reason: "storage_requires_review" },
    };
    const sameTargetDifferentReason = ownerInterventionKey(
      { ...base, result: { reason: "torrent_missing" } },
      { items: [{ mediaId: "media-1" }] },
    );
    const sameReasonDifferentKind = ownerInterventionKey(
      { ...base, kind: "cleanup_upgrade" },
      { items: [{ mediaId: "media-1" }] },
    );
    const baseline = ownerInterventionKey(base, {
      items: [{ mediaId: "media-1" }],
    });
    expect(sameTargetDifferentReason).not.toBe(baseline);
    expect(sameReasonDifferentKind).not.toBe(baseline);
  });

  test("gates reconciling statuses strictly on reviewReasons", () => {
    expect(needsOwnerReview("failed", null)).toBe(true);
    expect(needsOwnerReview("reconciling", "storage_requires_review")).toBe(
      true,
    );
    expect(needsOwnerReview("reconciling", "plex_unavailable")).toBe(false);
    expect(needsOwnerReview("reconciling", null)).toBe(false);
  });
});

describe("playbackReadyForNotification", () => {
  test("accepts unverified probe metadata for proven media_available notices only", () => {
    const unverified = { status: "unverified", ready: false } as const;
    expect(playbackReadyForNotification("media_available", unverified)).toBe(
      true,
    );
    expect(playbackReadyForNotification("media_upgraded", unverified)).toBe(
      false,
    );
    expect(playbackReadyForNotification("subtitles_ready", unverified)).toBe(
      false,
    );
  });

  test("still rejects incompatible, absent, and missing-audio playback states", () => {
    expect(
      playbackReadyForNotification("media_available", {
        status: "incompatible",
        ready: false,
      }),
    ).toBe(false);
    expect(
      playbackReadyForNotification("media_available", {
        status: "absent",
        ready: false,
      }),
    ).toBe(false);
    expect(
      playbackReadyForNotification("media_available", {
        status: "tracks_missing",
        ready: false,
        missing: "audio",
      }),
    ).toBe(false);
    expect(
      playbackReadyForNotification("media_available", {
        status: "tracks_missing",
        ready: false,
        missing: "subtitles",
      }),
    ).toBe(true);
  });
});
