import type {
  ResearchWorkerState,
  ResearchWorkerStatus,
} from "@shepherdjerred/iris-protocol/interactive";
import { FileText, FolderOpen, Loader2, Microscope } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";
import { getOrCreateSessionStreamStore } from "#src/sync/stream-store.ts";

export type ResearchWorkersSummary = {
  readonly total: number;
  readonly running: number;
  readonly done: number;
  readonly errored: number;
  readonly totalSources: number;
  readonly totalTokens: number;
};

export function summarizeResearchWorkers(
  workers: readonly ResearchWorkerState[],
): ResearchWorkersSummary {
  let running = 0;
  let done = 0;
  let errored = 0;
  let totalSources = 0;
  let totalTokens = 0;
  for (const worker of workers) {
    if (worker.status === "running") running += 1;
    else if (worker.status === "done") done += 1;
    else errored += 1;
    totalSources += worker.sourcesCount;
    totalTokens += worker.inputTokens + worker.outputTokens;
  }
  return {
    total: workers.length,
    running,
    done,
    errored,
    totalSources,
    totalTokens,
  };
}

export function formatCompactTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) {
    return `${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}k`;
  }
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

export function formatWorkerElapsed(
  startedAt: string,
  finishedAt: string | undefined,
  nowMs: number,
): string {
  const startMs = Date.parse(startedAt);
  const endMs = finishedAt === undefined ? nowMs : Date.parse(finishedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "—";
  const sec = Math.max(0, Math.round((endMs - startMs) / 1000));
  if (sec < 60) return `${String(sec)}s`;
  return `${String(Math.floor(sec / 60))}m ${String(sec % 60)}s`;
}

export function normalizeScratchOutFile(outFile: string): string {
  const trimmed = outFile.trim();
  const scratchIdx = trimmed.indexOf("/scratch/");
  if (scratchIdx !== -1) {
    return trimmed.slice(scratchIdx + "/scratch/".length).replace(/^\/+/u, "");
  }
  return trimmed.replace(/^\.\//u, "").replace(/^\/+/u, "");
}

function formatShortModelId(modelId: string): string {
  const slash = modelId.lastIndexOf("/");
  return slash === -1 ? modelId : modelId.slice(slash + 1);
}

function WorkerStatusBadge({
  status,
}: {
  readonly status: ResearchWorkerStatus;
}) {
  if (status === "running") {
    return (
      <span className="iris-research-status" data-status="running">
        <Loader2 size={12} className="iris-spin" aria-hidden="true" />
        <span>Running</span>
      </span>
    );
  }
  const label = status === "done" ? "Done" : "Failed";
  return (
    <span className="iris-research-status" data-status={status}>
      <span className="iris-research-status-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

function WorkerMetaRow(props: {
  readonly worker: ResearchWorkerState;
  readonly elapsed: string;
  readonly tokens: number;
}) {
  const { worker, elapsed, tokens } = props;
  const isSearching =
    worker.status === "running" &&
    worker.steps === 0 &&
    worker.sourcesCount === 0;

  return (
    <div className="iris-research-worker-meta iris-ic-tabular">
      {isSearching ? (
        <span>Searching…</span>
      ) : (
        <>
          <span>
            {String(worker.steps)} {worker.steps === 1 ? "step" : "steps"}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {String(worker.sourcesCount)}{" "}
            {worker.sourcesCount === 1 ? "source" : "sources"}
          </span>
        </>
      )}
      <span aria-hidden="true">·</span>
      <span>{elapsed}</span>
      {tokens > 0 ? (
        <>
          <span aria-hidden="true">·</span>
          <span>{formatCompactTokens(tokens)} tok</span>
        </>
      ) : null}
    </div>
  );
}

function ResearchWorkerCard(props: {
  readonly worker: ResearchWorkerState;
  readonly nowMs: number;
  readonly onOpenOutFile: (relativePath: string) => void;
}) {
  const { worker, nowMs, onOpenOutFile } = props;
  const elapsed = formatWorkerElapsed(
    worker.startedAt,
    worker.finishedAt,
    nowMs,
  );
  const tokens = worker.inputTokens + worker.outputTokens;
  const outPath =
    worker.outFile !== undefined && worker.outFile.trim() !== ""
      ? normalizeScratchOutFile(worker.outFile)
      : null;

  return (
    <li className="iris-research-worker-card" data-status={worker.status}>
      <div className="iris-research-worker-head">
        <div className="iris-research-worker-title-row">
          <WorkerStatusBadge status={worker.status} />
          <span className="iris-research-worker-label">{worker.label}</span>
        </div>
        <span className="iris-research-model-tag">
          {formatShortModelId(worker.modelId)}
        </span>
      </div>
      <WorkerMetaRow worker={worker} elapsed={elapsed} tokens={tokens} />
      {worker.status === "error" &&
      worker.error !== undefined &&
      worker.error !== "" ? (
        <div
          className="iris-error-banner iris-research-worker-error"
          role="alert"
        >
          {worker.error}
        </div>
      ) : null}
      {outPath === null ? null : (
        <div className="iris-research-worker-foot">
          <button
            type="button"
            className="iris-research-file-link"
            aria-label={`Open ${outPath} for ${worker.label}`}
            onClick={() => {
              onOpenOutFile(outPath);
            }}
          >
            <FileText size={12} aria-hidden="true" />
            <span>{outPath}</span>
          </button>
        </div>
      )}
    </li>
  );
}

export function ResearchProgressContent(props: {
  readonly workers: readonly ResearchWorkerState[];
  readonly nowMs: number;
  readonly onOpenScratchFile: (initialPath?: string) => void;
}) {
  const { workers, nowMs, onOpenScratchFile } = props;
  const summary = summarizeResearchWorkers(workers);

  if (workers.length === 0) {
    return (
      <div className="iris-research-wb">
        <div className="iris-wb-empty">
          <Microscope size={26} aria-hidden="true" />
          <h3>No research workers yet</h3>
          <p>
            Choose a level from the <strong>Research</strong> pill in the
            composer or run <code>/research</code> to launch parallel workers
            and track live progress here.
          </p>
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            onClick={() => {
              onOpenScratchFile();
            }}
          >
            <FolderOpen size={13} aria-hidden="true" /> Browse scratch/
          </button>
        </div>
      </div>
    );
  }

  const reportReady = summary.running === 0 && summary.done > 0;
  const sourcesLabel = `${String(summary.totalSources)} ${summary.totalSources === 1 ? "source" : "sources"}`;

  return (
    <div className="iris-research-wb">
      <div
        className="iris-research-summary iris-ic-tabular"
        data-running={summary.running > 0 ? "true" : "false"}
      >
        {summary.running > 0 ? (
          <span className="iris-thinking-dot" aria-hidden="true" />
        ) : null}
        <span className="iris-research-summary-primary">
          {String(summary.done)}/{String(summary.total)} done
        </span>
        {summary.errored > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span data-ic-tone="danger">{String(summary.errored)} failed</span>
          </>
        ) : null}
        <span aria-hidden="true">·</span>
        <span>{sourcesLabel}</span>
        {summary.totalTokens > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{formatCompactTokens(summary.totalTokens)} tok</span>
          </>
        ) : null}
      </div>

      <div className="iris-research-actions">
        <button
          type="button"
          className={
            reportReady
              ? "iris-btn iris-btn-sm iris-btn-primary"
              : "iris-btn iris-btn-sm"
          }
          onClick={() => {
            onOpenScratchFile("research/report.md");
          }}
        >
          <FileText size={13} aria-hidden="true" /> Open report.md
        </button>
        <button
          type="button"
          className="iris-btn iris-btn-ghost iris-btn-sm"
          onClick={() => {
            onOpenScratchFile();
          }}
        >
          <FolderOpen size={13} aria-hidden="true" /> Browse scratch/
        </button>
      </div>

      <ul
        className="iris-research-worker-list"
        role="list"
        aria-label="Research workers"
      >
        {workers.map((worker) => (
          <ResearchWorkerCard
            key={worker.id}
            worker={worker}
            nowMs={nowMs}
            onOpenOutFile={(path) => {
              onOpenScratchFile(path);
            }}
          />
        ))}
      </ul>
    </div>
  );
}

export function ResearchProgressView({
  sessionId,
}: {
  readonly sessionId: string;
}) {
  const { openWorkbench } = useWorkbench();
  const store = useMemo(
    () => getOrCreateSessionStreamStore(sessionId),
    [sessionId],
  );
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const workers = snapshot.stream.researchWorkers;
  const hasRunning = workers.some((w) => w.status === "running");
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!hasRunning) return;
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [hasRunning]);

  return (
    <ResearchProgressContent
      workers={workers}
      nowMs={nowMs}
      onOpenScratchFile={(initialPath) => {
        openWorkbench({
          kind: "scratch_files",
          sessionId,
          title: "Workspace files",
          ...(initialPath === undefined ? {} : { initialPath }),
        });
      }}
    />
  );
}
