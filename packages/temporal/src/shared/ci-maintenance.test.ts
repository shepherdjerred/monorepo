import { describe, expect, test } from "vitest";
import {
  initialMaintenanceState,
  MAX_MAIN_MOVED_RETRIES,
  MAX_PRE_WORK_RETRIES,
  MAX_QUEUED_AGE_OUTS,
  MAX_RAM_SEED_RETRIES,
  nextMaintenanceCandidate,
  queuedMaintenanceAgeOut,
  QUEUED_AGE_OUT_MS,
  recordMaintenanceObservation,
  type CiMaintenanceKind,
  type MaintenanceCandidate,
  type MaintenanceObservation,
  type MaintenanceState,
} from "./ci-maintenance.ts";
import {
  clearBlockedMaintenanceStream,
  MAX_FINGERPRINT_UNBLOCKS,
  unblockAdvancedMaintenanceStreams,
} from "@shepherdjerred/ops-model/temporal/ci-maintenance-retries.ts";

const source = "a".repeat(40);
const bounded = { bounded: true };
const candidate = (kind: CiMaintenanceKind): MaintenanceCandidate => ({
  kind,
  source,
  fingerprint: `${kind}-v1`,
  frozen: false,
});
const at = (minutes: number) =>
  new Date(Date.UTC(2026, 10, 27, 4, 0) + minutes * 60_000).toISOString();

function submit(state: MaintenanceState, kind: CiMaintenanceKind, id: string) {
  state.pending = {
    ...candidate(kind),
    requestId: id,
    pipeline: 100,
    queuedSince: at(0),
  };
}

function observe(
  status: string,
  observedAt: string,
  startedWork = false,
): MaintenanceObservation {
  return {
    enabled: true,
    busy: false,
    candidates: [],
    observedAt,
    pending: { number: 100, status, source, startedWork },
  };
}

function observeMainMoved(
  observedAt: string,
  status = "failure",
): MaintenanceObservation {
  return {
    enabled: true,
    busy: false,
    candidates: [],
    observedAt,
    pending: {
      number: 27_129,
      status,
      source,
      startedWork: true,
      mainMoved: true,
    },
  };
}

describe("bounded pre-work retries", () => {
  test("retry a transient pre-work error, then block after the bound", () => {
    const state = initialMaintenanceState();
    for (let attempt = 1; attempt <= MAX_PRE_WORK_RETRIES; attempt++) {
      submit(state, "workspace-golden", `request-${attempt.toString()}`);
      recordMaintenanceObservation(
        state,
        observe("error", at(attempt)),
        bounded,
      );
      expect(state.pending).toBeNull();
      expect(state.blocked).toEqual({});
      expect(state.preWorkRetries).toEqual({ "workspace-golden": attempt });
      expect(state.observation).toBe(
        `Pipeline 100 ended error before starting work; retry ${attempt.toString()} of 6 next tick`,
      );
    }
    submit(state, "workspace-golden", "request-final");
    recordMaintenanceObservation(state, observe("error", at(99)), bounded);
    expect(state.blocked["workspace-golden"]).toEqual({
      requestId: "request-final",
      reason:
        "Pipeline 100 ended error before starting work after 6 automatic retries; inspect before retrying",
      blockedAt: at(99),
    });
    expect(state.preWorkRetries).toEqual({});
  });

  test("a success resets the count and the legacy policy never blocks", () => {
    const state = initialMaintenanceState();
    submit(state, "ci-images", "request-1");
    recordMaintenanceObservation(state, observe("error", at(1)), bounded);
    expect(state.preWorkRetries).toEqual({ "ci-images": 1 });
    submit(state, "ci-images", "request-2");
    recordMaintenanceObservation(state, observe("success", at(2)), bounded);
    expect(state.preWorkRetries).toEqual({});
    expect(state.completed["ci-images"]).toBe("ci-images-v1");

    const legacy = initialMaintenanceState();
    for (let attempt = 0; attempt < 20; attempt++) {
      submit(legacy, "ci-images", `legacy-${attempt.toString()}`);
      recordMaintenanceObservation(legacy, observe("error", at(attempt)));
    }
    expect(legacy.blocked).toEqual({});
    expect(legacy.preWorkRetries).toBeUndefined();
  });

  test("a started-work failure still blocks immediately", () => {
    const state = initialMaintenanceState();
    submit(state, "ci-images", "request-1");
    recordMaintenanceObservation(state, observe("error", at(1)), bounded);
    submit(state, "ci-images", "request-2");
    recordMaintenanceObservation(
      state,
      observe("failure", at(2), true),
      bounded,
    );
    expect(state.blocked["ci-images"]?.reason).toBe(
      "Pipeline 100 ended failure; inspect before retrying",
    );
    expect(state.preWorkRetries).toEqual({});
  });
});

describe("bounded RAM golden seed retries", () => {
  test("a RAM seed that fails after starting work retries, then blocks after the bound", () => {
    const state = initialMaintenanceState();
    expect(MAX_RAM_SEED_RETRIES).toBe(6);
    for (let attempt = 1; attempt <= MAX_RAM_SEED_RETRIES; attempt++) {
      submit(state, "workspace-golden-ram", `seed-${attempt.toString()}`);
      recordMaintenanceObservation(
        state,
        observe("failure", at(attempt), true),
        bounded,
      );
      expect(state.pending).toBeNull();
      expect(state.blocked).toEqual({});
      expect(state.workRetries).toEqual({ "workspace-golden-ram": attempt });
      expect(state.observation).toBe(
        `Pipeline 100 ended failure; workspace-golden-ram is disposable, retry ${attempt.toString()} of 6 next tick`,
      );
      // Not completed, so the next tick proposes the seed again.
      expect(
        nextMaintenanceCandidate(
          state,
          [candidate("workspace-golden-ram")],
          bounded,
        )?.kind,
      ).toBe("workspace-golden-ram");
    }
    submit(state, "workspace-golden-ram", "seed-final");
    recordMaintenanceObservation(
      state,
      observe("killed", at(99), true),
      bounded,
    );
    expect(state.blocked["workspace-golden-ram"]).toEqual({
      requestId: "seed-final",
      reason:
        "Pipeline 100 ended killed after 6 automatic retries of the disposable workspace-golden-ram stream; inspect before retrying",
      blockedAt: at(99),
    });
    expect(state.workRetries).toEqual({});
  });

  test("a seed that succeeds clears its retries, and a pre-work ending keeps its own count", () => {
    const state = initialMaintenanceState();
    submit(state, "workspace-golden-ram", "seed-1");
    recordMaintenanceObservation(state, observe("error", at(1)), bounded);
    expect(state.preWorkRetries).toEqual({ "workspace-golden-ram": 1 });
    submit(state, "workspace-golden-ram", "seed-2");
    recordMaintenanceObservation(
      state,
      observe("failure", at(2), true),
      bounded,
    );
    expect(state.preWorkRetries).toEqual({});
    expect(state.workRetries).toEqual({ "workspace-golden-ram": 1 });
    submit(state, "workspace-golden-ram", "seed-3");
    recordMaintenanceObservation(
      state,
      observe("success", at(3), true),
      bounded,
    );
    expect(state.workRetries).toEqual({});
    expect(state.blocked).toEqual({});
    // Completed only once its snapshot is published.
    expect(state.goldenRamSnapshot?.requestId).toBe("seed-3");
  });

  test("every other stream's started-work failure still blocks at once", () => {
    for (const kind of [
      "release-notes",
      "ci-images",
      "workspace-seeds",
      "workspace-golden",
    ] as const) {
      const state = initialMaintenanceState();
      submit(state, kind, "request-1");
      recordMaintenanceObservation(
        state,
        observe("failure", at(1), true),
        bounded,
      );
      expect(state.blocked[kind]?.reason).toBe(
        "Pipeline 100 ended failure; inspect before retrying",
      );
      expect(state.workRetries).toBeUndefined();
    }
  });
});

describe("bounded release-notes main-moved retries", () => {
  test("retries a release-notes failure caused by main moving mid-run, then blocks after the bound", () => {
    const state = initialMaintenanceState();
    expect(MAX_MAIN_MOVED_RETRIES).toBe(6);
    for (let attempt = 1; attempt <= MAX_MAIN_MOVED_RETRIES; attempt++) {
      submit(state, "release-notes", `rel-${attempt.toString()}`);
      recordMaintenanceObservation(
        state,
        observeMainMoved(at(attempt)),
        bounded,
      );
      expect(state.pending).toBeNull();
      expect(state.blocked).toEqual({});
      expect(state.mainMovedRetries).toEqual({ "release-notes": attempt });
      expect(state.observation).toBe(
        `Pipeline 27129 ended failure because main moved during release-please; retry ${attempt.toString()} of 6 next tick`,
      );
      // Not completed and not blocked, so the next tick selects release-notes on the newer main SHA.
      expect(
        nextMaintenanceCandidate(
          state,
          [
            {
              kind: "release-notes",
              source: "b".repeat(40),
              fingerprint: "b".repeat(40),
              frozen: false,
            },
          ],
          bounded,
        )?.source,
      ).toBe("b".repeat(40));
    }
    submit(state, "release-notes", "rel-final");
    recordMaintenanceObservation(state, observeMainMoved(at(99)), bounded);
    expect(state.blocked["release-notes"]).toEqual({
      requestId: "rel-final",
      reason:
        "Pipeline 27129 ended failure because main moved during release-please after 6 automatic retries; inspect before retrying",
      blockedAt: at(99),
    });
    expect(state.mainMovedRetries).toEqual({});
  });

  test("resets main-moved retries on success and blocks immediately on a genuine release-notes failure", () => {
    const state = initialMaintenanceState();
    submit(state, "release-notes", "rel-1");
    recordMaintenanceObservation(state, observeMainMoved(at(1)), bounded);
    expect(state.mainMovedRetries).toEqual({ "release-notes": 1 });

    submit(state, "release-notes", "rel-2");
    recordMaintenanceObservation(
      state,
      observe("success", at(2), true),
      bounded,
    );
    expect(state.mainMovedRetries).toEqual({});
    expect(state.completed["release-notes"]).toBe("release-notes-v1");

    // A genuine failure (mainMoved omitted) still blocks immediately even after prior main-moved retries.
    submit(state, "release-notes", "rel-3");
    recordMaintenanceObservation(state, observeMainMoved(at(3)), bounded);
    expect(state.mainMovedRetries).toEqual({ "release-notes": 1 });
    submit(state, "release-notes", "rel-4");
    recordMaintenanceObservation(
      state,
      observe("failure", at(4), true),
      bounded,
    );
    expect(state.blocked["release-notes"]).toEqual({
      requestId: "rel-4",
      reason: "Pipeline 100 ended failure; inspect before retrying",
      blockedAt: at(4),
    });
    expect(state.mainMovedRetries).toEqual({});
  });

  test("does not apply release-notes main-moved retries to unrelated streams", () => {
    const state = initialMaintenanceState();
    submit(state, "ci-images", "img-1");
    recordMaintenanceObservation(state, observeMainMoved(at(1)), bounded);
    expect(state.blocked["ci-images"]).toEqual({
      requestId: "img-1",
      reason: "Pipeline 27129 ended failure; inspect before retrying",
      blockedAt: at(1),
    });
    expect(state.mainMovedRetries).toBeUndefined();
  });
});

describe("queued age-out", () => {
  test("starts the clock for a request an earlier coordinator submitted", () => {
    const state = initialMaintenanceState();
    state.pending = { ...candidate("ci-images"), requestId: "r", pipeline: 7 };
    const queued = { ...observe("pending", at(0)), pending: null };
    recordMaintenanceObservation(state, queued);
    expect(state.pending.queuedSince).toBeUndefined();
    recordMaintenanceObservation(
      state,
      {
        ...queued,
        pending: { number: 7, status: "pending", source, startedWork: false },
      },
      bounded,
    );
    expect(state.pending.queuedSince).toBe(at(0));
    recordMaintenanceObservation(
      state,
      {
        ...queued,
        observedAt: at(5),
        pending: { number: 7, status: "pending", source, startedWork: false },
      },
      bounded,
    );
    expect(state.pending.queuedSince).toBe(at(0));
  });

  test("ages out only a request queued past the bound, once", () => {
    const state = initialMaintenanceState();
    submit(state, "ci-images", "request-1");
    const bound = QUEUED_AGE_OUT_MS / 60_000;
    expect(
      queuedMaintenanceAgeOut(state, observe("pending", at(bound - 1))),
    ).toBeUndefined();
    expect(
      queuedMaintenanceAgeOut(state, observe("running", at(bound + 1))),
    ).toBeUndefined();
    expect(
      queuedMaintenanceAgeOut(state, observe("pending", at(bound + 1), true)),
    ).toBeUndefined();
    const due = queuedMaintenanceAgeOut(state, observe("pending", at(bound)));
    expect(due?.requestId).toBe("request-1");
    if (state.pending === null) throw new Error("Missing pending request");
    state.pending.cancelRequestedAt = at(bound);
    expect(
      queuedMaintenanceAgeOut(state, observe("pending", at(bound + 30))),
    ).toBeUndefined();
  });

  test("a stuck age-out settles without counting as a retry", () => {
    const state = initialMaintenanceState();
    submit(state, "ci-images", "request-1");
    if (state.pending === null) throw new Error("Missing pending request");
    state.pending.cancelRequestedAt = at(120);
    recordMaintenanceObservation(state, observe("killed", at(125)), bounded);
    expect(state.pending).toBeNull();
    expect(state.lastKind).toBe("ci-images");
    expect(state.blocked).toEqual({});
    expect(state.preWorkRetries).toBeUndefined();
    expect(state.ageOuts).toEqual({ "ci-images": 1 });
    expect(state.observation).toBe(
      "Aged out pipeline 100 after it got stuck in the queue (1 of 3); rotating to the next stream",
    );
  });

  test("a stream stuck three times in a row blocks with a clear reason", () => {
    const state = initialMaintenanceState();
    for (let round = 1; round <= MAX_QUEUED_AGE_OUTS; round++) {
      submit(state, "workspace-golden", `request-${round.toString()}`);
      if (state.pending === null) throw new Error("Missing pending request");
      state.pending.cancelRequestedAt = at(round * 130);
      recordMaintenanceObservation(
        state,
        observe("killed", at(round * 130 + 5)),
        bounded,
      );
    }
    expect(state.blocked["workspace-golden"]).toEqual({
      requestId: "request-3",
      reason:
        "Pipeline 100 was aged out of the queue 3 times in a row with evidence it could not run; check its agent pool and labels before retrying",
      blockedAt: at(395),
    });
    expect(state.ageOuts).toEqual({});
  });

  test("a request an agent takes resets its stream's age-outs and records startedAt", () => {
    const state = initialMaintenanceState();
    state.ageOuts = { "workspace-golden": 2, "ci-images": 1 };
    submit(state, "workspace-golden", "request-1");
    recordMaintenanceObservation(state, observe("pending", at(5)), bounded);
    expect(state.pending?.startedAt).toBeUndefined();
    expect(state.ageOuts).toEqual({ "workspace-golden": 2, "ci-images": 1 });
    recordMaintenanceObservation(state, observe("running", at(10)), bounded);
    expect(state.pending?.startedAt).toBe(at(10));
    expect(state.ageOuts).toEqual({ "ci-images": 1 });
    recordMaintenanceObservation(state, observe("running", at(15)), bounded);
    expect(state.pending?.startedAt).toBe(at(10));
  });
});

describe("inspection heartbeat", () => {
  test("only a bounded coordinator records each successful inspection, pending or not", () => {
    const state = initialMaintenanceState();
    recordMaintenanceObservation(state, observe("pending", at(5)));
    expect(state.inspectedAt).toBeUndefined();
    recordMaintenanceObservation(state, observe("pending", at(5)), bounded);
    expect(state.inspectedAt).toBe(at(5));
    submit(state, "ci-images", "request-1");
    recordMaintenanceObservation(state, observe("pending", at(10)), bounded);
    expect(state.inspectedAt).toBe(at(10));
  });
});

describe("stream rotation", () => {
  const all = [
    candidate("release-notes"),
    candidate("ci-images"),
    candidate("workspace-seeds"),
    candidate("workspace-golden"),
  ];

  test("bounded selection visits every stream before repeating one", () => {
    const state = initialMaintenanceState();
    const picked: CiMaintenanceKind[] = [];
    for (let turn = 0; turn < 8; turn++) {
      const next = nextMaintenanceCandidate(state, all, bounded);
      if (next === undefined) throw new Error("No candidate");
      picked.push(next.kind);
      state.lastKind = next.kind;
    }
    expect(picked).toEqual([
      "workspace-seeds",
      "workspace-golden",
      "release-notes",
      "ci-images",
      "workspace-seeds",
      "workspace-golden",
      "release-notes",
      "ci-images",
    ]);
  });

  test("the legacy order only defers the last stream, which can starve a third", () => {
    const state = initialMaintenanceState();
    const picked: CiMaintenanceKind[] = [];
    for (let turn = 0; turn < 4; turn++) {
      const next = nextMaintenanceCandidate(state, all);
      if (next === undefined) throw new Error("No candidate");
      picked.push(next.kind);
      state.lastKind = next.kind;
    }
    expect(picked).toEqual([
      "release-notes",
      "ci-images",
      "release-notes",
      "ci-images",
    ]);
  });
});

describe("auto-unblock on advancing source fingerprint", () => {
  const autoUnblock = { bounded: true, autoUnblockOnNewFingerprint: true };

  test("stays blocked on the same fingerprint and auto-unblocks once main advances to a new fingerprint", () => {
    const state = initialMaintenanceState();
    submit(state, "ci-images", "req-v1");
    recordMaintenanceObservation(
      state,
      observe("failure", at(1), true),
      autoUnblock,
    );
    expect(state.blocked["ci-images"]).toEqual({
      requestId: "req-v1",
      reason: "Pipeline 100 ended failure; inspect before retrying",
      blockedAt: at(1),
      fingerprint: "ci-images-v1",
    });

    // Same failed fingerprint stays blocked.
    expect(
      unblockAdvancedMaintenanceStreams(
        state,
        [candidate("ci-images")],
        autoUnblock,
      ),
    ).toEqual([]);
    expect(state.blocked["ci-images"]?.requestId).toBe("req-v1");
    expect(
      nextMaintenanceCandidate(state, [candidate("ci-images")], autoUnblock),
    ).toBeUndefined();

    // Legacy policy never auto-unblocks even when the fingerprint advances.
    const advanced: MaintenanceCandidate = {
      kind: "ci-images",
      source: "b".repeat(40),
      fingerprint: "ci-images-v2",
      frozen: false,
    };
    expect(
      unblockAdvancedMaintenanceStreams(state, [advanced], bounded),
    ).toEqual([]);
    expect(state.blocked["ci-images"]?.requestId).toBe("req-v1");

    // New fingerprint unblocks automatically and selects the candidate.
    expect(
      unblockAdvancedMaintenanceStreams(state, [advanced], autoUnblock),
    ).toEqual(["ci-images"]);
    expect(state.blocked).toEqual({});
    expect(state.fingerprintUnblocks).toEqual({ "ci-images": 1 });
    expect(nextMaintenanceCandidate(state, [advanced], autoUnblock)).toEqual(
      advanced,
    );
  });

  test("bounds automatic unblocks across consecutive broken fingerprints and resets on success or manual retry", () => {
    const state = initialMaintenanceState();
    expect(MAX_FINGERPRINT_UNBLOCKS).toBe(3);

    const failFingerprint = (version: number) => {
      const fingerprint = `ci-images-v${version.toString()}`;
      state.pending = {
        kind: "ci-images",
        source,
        fingerprint,
        frozen: false,
        requestId: `req-v${version.toString()}`,
        pipeline: 100 + version,
        queuedSince: at(version),
      };
      recordMaintenanceObservation(
        state,
        observe("failure", at(version + 1), true),
        autoUnblock,
      );
    };

    failFingerprint(1);
    for (let retry = 1; retry <= MAX_FINGERPRINT_UNBLOCKS; retry++) {
      const nextCand: MaintenanceCandidate = {
        kind: "ci-images",
        source,
        fingerprint: `ci-images-v${(retry + 1).toString()}`,
        frozen: false,
      };
      expect(
        unblockAdvancedMaintenanceStreams(state, [nextCand], autoUnblock),
      ).toEqual(["ci-images"]);
      expect(state.fingerprintUnblocks).toEqual({ "ci-images": retry });
      failFingerprint(retry + 1);
    }

    // After MAX_FINGERPRINT_UNBLOCKS consecutive failed fingerprints, a 5th
    // fingerprint stays blocked until an operator intervenes.
    const fifth: MaintenanceCandidate = {
      kind: "ci-images",
      source,
      fingerprint: "ci-images-v5",
      frozen: false,
    };
    expect(
      unblockAdvancedMaintenanceStreams(state, [fifth], autoUnblock),
    ).toEqual([]);
    expect(state.blocked["ci-images"]?.requestId).toBe("req-v4");
    expect(state.fingerprintUnblocks).toEqual({ "ci-images": 3 });

    // Manual retry clears the block and restores the auto-unblock budget.
    clearBlockedMaintenanceStream(state, "ci-images");
    expect(state.blocked).toEqual({});
    expect(state.fingerprintUnblocks).toEqual({});

    // A success after an auto-unblock also resets the budget.
    failFingerprint(5);
    expect(
      unblockAdvancedMaintenanceStreams(
        state,
        [
          {
            kind: "ci-images",
            source,
            fingerprint: "ci-images-v6",
            frozen: false,
          },
        ],
        autoUnblock,
      ),
    ).toEqual(["ci-images"]);
    expect(state.fingerprintUnblocks).toEqual({ "ci-images": 1 });
    state.pending = {
      kind: "ci-images",
      source,
      fingerprint: "ci-images-v6",
      frozen: false,
      requestId: "req-v6",
      pipeline: 106,
      queuedSince: at(20),
    };
    recordMaintenanceObservation(
      state,
      observe("success", at(21), true),
      autoUnblock,
    );
    expect(state.completed["ci-images"]).toBe("ci-images-v6");
    expect(state.fingerprintUnblocks).toEqual({});
  });

  test("never auto-unblocks frozen candidates or blocks without a recorded fingerprint, and clears blocks when reverted to completed", () => {
    const state = initialMaintenanceState();
    state.blocked["release-notes"] = {
      requestId: "absent-1",
      reason: "Operator confirmed submission absent",
    };
    expect(
      unblockAdvancedMaintenanceStreams(
        state,
        [
          {
            kind: "release-notes",
            source: "b".repeat(40),
            fingerprint: "b".repeat(40),
            frozen: false,
          },
        ],
        autoUnblock,
      ),
    ).toEqual([]);
    expect(state.blocked["release-notes"]?.requestId).toBe("absent-1");

    state.completed["ci-images"] = "ci-images-v0";
    state.blocked["ci-images"] = {
      requestId: "req-v1",
      reason: "Pipeline 100 ended failure; inspect before retrying",
      fingerprint: "ci-images-v1",
    };
    // Frozen candidate does not burn an auto-unblock.
    expect(
      unblockAdvancedMaintenanceStreams(
        state,
        [
          {
            kind: "ci-images",
            source,
            fingerprint: "ci-images-v2",
            frozen: true,
          },
        ],
        autoUnblock,
      ),
    ).toEqual([]);
    expect(state.blocked["ci-images"]?.requestId).toBe("req-v1");

    // Reverting to the already-completed fingerprint clears the block cleanly without burning retry budget.
    expect(
      unblockAdvancedMaintenanceStreams(
        state,
        [
          {
            kind: "ci-images",
            source,
            fingerprint: "ci-images-v0",
            frozen: false,
          },
        ],
        autoUnblock,
      ),
    ).toEqual(["ci-images"]);
    expect(state.blocked["ci-images"]).toBeUndefined();
    expect(state.fingerprintUnblocks).toBeUndefined();
  });
});
