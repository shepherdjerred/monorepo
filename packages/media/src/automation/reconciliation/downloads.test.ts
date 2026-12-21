import { describe, expect, test, vi } from "vitest";
import type { TorrentObservation } from "#integrations/qbittorrent.ts";
import {
  fetchOwnedTorrentObservation,
  runCursorNullDownloadSweepPhases,
} from "./download-phases.ts";

function createExecution(controller = new AbortController()) {
  const assertActive = vi.fn(() => {
    controller.signal.throwIfAborted();
  });
  return {
    controller,
    execution: {
      signal: controller.signal,
      assertActive,
    },
  };
}

function makeObservedTorrent(progress: number): TorrentObservation {
  return {
    hash: "a".repeat(40),
    infohash_v1: "a".repeat(40),
    infohash_v2: "",
    name: "Fixture Movie",
    state: progress === 1 ? "uploading" : "downloading",
    category: "media",
    tags: "media-op-1,media-attempt-attempt-1",
    progress,
    ratio: { kind: "finite", value: 0 },
    seeding_time: 0,
    size: 1024,
    save_path: "/downloads/media/attempt-1",
    content_path: "/downloads/media/attempt-1/movie.mkv",
    auto_tmm: false,
    ratio_limit: -1,
    seeding_time_limit: -1,
    inactive_seeding_time_limit: -1,
    max_ratio: -1,
    max_seeding_time: -1,
    max_inactive_seeding_time: -1,
    force_start: false,
    share_limit_action: "Stop",
  };
}

describe("sweepDownloads cancellation and phase bounding", () => {
  test("propagates bounded AbortSignals linked to the Activity cancellation signal into cursor-null phases", async () => {
    const { controller, execution } = createExecution();
    const seenSignals: (AbortSignal | undefined)[] = [];
    const order: string[] = [];

    await runCursorNullDownloadSweepPhases({
      execution,
      refreshWriterLease: (signal) => {
        order.push("lease");
        seenSignals.push(signal);
        return Promise.resolve();
      },
      refreshExclusionProofs: (signal) => {
        order.push("exclusion");
        seenSignals.push(signal);
        return Promise.resolve();
      },
      sweepSubtitleReplacements: () => {
        order.push("subtitles");
        return Promise.resolve();
      },
      settleRuntime: () => {
        order.push("runtime");
        return Promise.resolve();
      },
    });

    expect(order).toEqual(["lease", "exclusion", "subtitles", "runtime"]);
    expect(seenSignals).toHaveLength(2);
    for (const signal of seenSignals) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
    }
    controller.abort(new Error("activity cancelled"));
    for (const signal of seenSignals) {
      expect(signal?.aborted).toBe(true);
    }
  });

  test("stops before later phases when the Activity deadline or cancellation fires", async () => {
    const { controller, execution } = createExecution();
    const refreshExclusionProofs = vi.fn(() => Promise.resolve());
    const sweepSubtitleReplacements = vi.fn(() => Promise.resolve());
    const settleRuntime = vi.fn(() => Promise.resolve());

    await expect(
      runCursorNullDownloadSweepPhases({
        execution,
        refreshWriterLease: () => {
          controller.abort(new Error("deadline exceeded"));
          return Promise.resolve();
        },
        refreshExclusionProofs,
        sweepSubtitleReplacements,
        settleRuntime,
      }),
    ).rejects.toThrow("deadline exceeded");

    expect(refreshExclusionProofs).not.toHaveBeenCalled();
    expect(sweepSubtitleReplacements).not.toHaveBeenCalled();
    expect(settleRuntime).not.toHaveBeenCalled();
  });

  test("forwards a shared bounded AbortSignal to qBittorrent login, observe, and files calls", async () => {
    const { controller, execution } = createExecution();
    const loginSignals: (AbortSignal | undefined)[] = [];
    const observeSignals: (AbortSignal | undefined)[] = [];
    const filesSignals: (AbortSignal | undefined)[] = [];
    const observedTorrent = makeObservedTorrent(1);

    const result = await fetchOwnedTorrentObservation(
      {
        login: vi.fn((signal?: AbortSignal) => {
          loginSignals.push(signal);
          return Promise.resolve();
        }),
        observe: vi.fn((_hash: string, signal?: AbortSignal) => {
          observeSignals.push(signal);
          return Promise.resolve(observedTorrent);
        }),
        validateOwnership: vi.fn(),
        files: vi.fn((_hash: string, signal?: AbortSignal) => {
          filesSignals.push(signal);
          return Promise.resolve([]);
        }),
      },
      execution,
      {
        infoHash: "a".repeat(40),
        operationId: "op-1",
        attemptId: "attempt-1",
        sourcePath: "/downloads/media/attempt-1",
      },
    );

    expect(result).toEqual({ torrent: observedTorrent, files: [] });
    expect(loginSignals).toHaveLength(1);
    expect(observeSignals).toHaveLength(1);
    expect(filesSignals).toHaveLength(1);
    const [signal] = loginSignals;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(observeSignals[0]).toBe(signal);
    expect(filesSignals[0]).toBe(signal);
    expect(signal?.aborted).toBe(false);
    controller.abort(new Error("cancelled"));
    expect(signal?.aborted).toBe(true);
  });

  test("returns null without fetching files when qBittorrent no longer holds the torrent", async () => {
    const { execution } = createExecution();
    const files = vi.fn(() => Promise.resolve([]));
    const result = await fetchOwnedTorrentObservation(
      {
        login: vi.fn(() => Promise.resolve()),
        observe: vi.fn(() => Promise.resolve(null)),
        validateOwnership: vi.fn(),
        files,
      },
      execution,
      {
        infoHash: "a".repeat(40),
        operationId: "op-1",
        attemptId: "attempt-1",
        sourcePath: "/downloads/media/attempt-1",
      },
    );

    expect(result).toBeNull();
    expect(files).not.toHaveBeenCalled();
  });
});
