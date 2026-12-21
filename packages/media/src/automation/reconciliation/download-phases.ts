import type { MediaAutomationContext } from "#automation/context.ts";

/**
 * Per-phase wall-clock cap for external network calls inside `sweepDownloads`.
 * Keeps a single stalled upstream (Kubernetes observer, Plex topology, or
 * qBittorrent) from holding a `media-network` Activity slot for the full
 * 5-minute start-to-close timeout.
 */
const DOWNLOAD_SWEEP_PHASE_TIMEOUT_MS = 45_000;

function phaseSignal(parent: AbortSignal): AbortSignal {
  return AbortSignal.any([
    parent,
    AbortSignal.timeout(DOWNLOAD_SWEEP_PHASE_TIMEOUT_MS),
  ]);
}

export async function runCursorNullDownloadSweepPhases(input: {
  execution: { signal: AbortSignal; assertActive: () => void };
  refreshWriterLease: (signal?: AbortSignal) => Promise<void>;
  refreshExclusionProofs: (signal?: AbortSignal) => Promise<void>;
  sweepSubtitleReplacements: () => Promise<void>;
  settleRuntime: () => Promise<void>;
}): Promise<void> {
  input.execution.assertActive();
  await input.refreshWriterLease(phaseSignal(input.execution.signal));
  input.execution.assertActive();
  await input.refreshExclusionProofs(phaseSignal(input.execution.signal));
  input.execution.assertActive();
  await input.sweepSubtitleReplacements();
  input.execution.assertActive();
  await input.settleRuntime();
  input.execution.assertActive();
}

export async function fetchOwnedTorrentObservation(
  qbittorrent: Pick<
    MediaAutomationContext["qbittorrent"],
    "login" | "observe" | "validateOwnership" | "files"
  >,
  execution: { signal: AbortSignal; assertActive: () => void },
  torrent: {
    infoHash: string;
    operationId: string;
    sourcePath: string;
    attemptId: string;
  },
) {
  execution.assertActive();
  const signal = phaseSignal(execution.signal);
  await qbittorrent.login(signal);
  const observed = await qbittorrent.observe(torrent.infoHash, signal);
  if (observed === null) return null;
  qbittorrent.validateOwnership(observed, {
    attemptId: torrent.attemptId,
    operationId: torrent.operationId,
    savePath: torrent.sourcePath,
  });
  const files =
    observed.progress === 1
      ? await qbittorrent.files(observed.hash, signal)
      : [];
  return { torrent: observed, files };
}
