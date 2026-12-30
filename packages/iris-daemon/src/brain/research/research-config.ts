import {
  lstat,
  mkdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { ResearchWorkerState } from "@shepherdjerred/iris-protocol/interactive";
import type { ResearchMode } from "@shepherdjerred/iris-protocol/sessions";
import {
  ScratchPathError,
  validateRelativePath,
} from "#src/store/scratch-files.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export type ResearchTierConfig = {
  readonly label: string;
  readonly minTurnMaxSteps: number;
  readonly targetWorkersMin: number;
  readonly targetWorkersMax: number;
  readonly workerMaxSteps: number;
  readonly requirePlanApproval: boolean;
  readonly description: string;
};

export const RESEARCH_TIER_CONFIG: Readonly<
  Record<ResearchMode, ResearchTierConfig>
> = {
  off: {
    label: "Off",
    minTurnMaxSteps: 0,
    targetWorkersMin: 0,
    targetWorkersMax: 0,
    workerMaxSteps: 10,
    requirePlanApproval: false,
    description: "Standard conversational assistant mode.",
  },
  quick: {
    label: "Quick",
    minTurnMaxSteps: 30,
    targetWorkersMin: 1,
    targetWorkersMax: 2,
    workerMaxSteps: 8,
    requirePlanApproval: false,
    description:
      "Focused multi-source brief with 1–2 parallel research workers.",
  },
  standard: {
    label: "Standard",
    minTurnMaxSteps: 65,
    targetWorkersMin: 3,
    targetWorkersMax: 5,
    workerMaxSteps: 12,
    requirePlanApproval: true,
    description:
      "Structured investigation with an approved plan, 3–5 parallel workers, and citation verification.",
  },
  deep: {
    label: "Deep",
    minTurnMaxSteps: 120,
    targetWorkersMin: 5,
    targetWorkersMax: 8,
    workerMaxSteps: 18,
    requirePlanApproval: true,
    description:
      "Exhaustive primary-source synthesis with an approved plan, 5–8 parallel workers, and rigorous citation verification.",
  },
};

export function resolveTurnMaxSteps(
  baseMaxSteps: number,
  researchMode: ResearchMode,
): number {
  if (researchMode === "off") return baseMaxSteps;
  return Math.max(
    baseMaxSteps,
    RESEARCH_TIER_CONFIG[researchMode].minTurnMaxSteps,
  );
}

export function buildResearchModeDirective(mode: ResearchMode): string {
  if (mode === "off") return "";
  const tier = RESEARCH_TIER_CONFIG[mode];
  const workerRange = `${String(tier.targetWorkersMin)}–${String(tier.targetWorkersMax)}`;
  const planRule = tier.requirePlanApproval
    ? "Call `update_plan` with `awaitApproval: true` before launching workers unless Jerred already confirmed scope or asked to run immediately."
    : "Call `update_plan` (`awaitApproval: false`) to publish a concise live checklist without blocking execution.";

  return [
    `### Active Research Mode: ${tier.label}`,
    `${tier.description} Read \`~/.iris/app/skills/research-mode.md\` (or \`~/.iris/skills/research-mode.md\` if a local override exists) before starting if you have not already loaded it in this session.`,
    `- **Budget & Scaling**: Target ${workerRange} parallel workers (\`--max-steps ${String(tier.workerMaxSteps)}\` per worker; turn budget >= ${String(tier.minTurnMaxSteps)} steps).`,
    "- **Clarify Once (`ask_user`)**: If the scope, criteria, timeframe, or constraints are genuinely ambiguous, run at most 1 round of `ask_user` (mark recommended defaults). Skip if the prompt is already clear.",
    `- **Research Plan (\`update_plan\`)**: ${planRule}`,
    `- **Parallel Fan-Out (\`iris-ask\`)**: Start with 1–2 broad landscape queries, then fan out scoped background workers in bash writing full evidence to \`$IRIS_SCRATCH/research/findings/\`: \`iris-ask --label "<angle>" --out-file research/findings/<slug>.md --max-steps ${String(tier.workerMaxSteps)} "<sub-question>" & ... wait\`. Keep orchestrator context small and cache-friendly.`,
    "- **Citation Verification Pass**: Before delivering, run an explicit verification pass checking every factual claim, figure, date, and URL in `$IRIS_SCRATCH/research/report.md` against primary retrieved evidence. Never fabricate citations; explicitly flag conflicts and evidence gaps.",
    '- **Delivery**: Write the verified report to `$IRIS_SCRATCH/research/report.md`. For completed multi-section reports, prefer publishing to the tailnet Artifacts review service via `toolkit artifacts publish "$IRIS_SCRATCH/research/report.md"` and put the clickable review URL prominently at the top of your reply. Also attach `$IRIS_SCRATCH/research/report.md` via `attach_file` (plus optional Typst PDF when appropriate), which opens directly inside Iris\'s inline Workbench Markdown reader without requiring a download, and include a crisp inline executive summary with clickable Markdown citations.',
  ].join("\n");
}

function isInsideRoot(rootReal: string, candidateReal: string): boolean {
  const prefix = rootReal.endsWith(path.sep)
    ? rootReal
    : `${rootReal}${path.sep}`;
  return candidateReal.startsWith(prefix);
}

export function validateScratchOutRelativePath(
  rawRelativePath: string,
): string {
  const normalized = validateRelativePath(rawRelativePath);
  if (normalized.endsWith("/")) {
    throw new ScratchPathError("Path outside scratch directory");
  }
  return normalized;
}

async function assertSafeScratchComponents(
  scratchReal: string,
  segments: readonly string[],
): Promise<void> {
  let current = scratchReal;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment === undefined) continue;
    current = path.join(current, segment);
    const info = await lstat(current).catch(() => null);
    if (info === null) break;
    if (info.isSymbolicLink()) {
      throw new ScratchPathError("Symlink path not allowed in scratch output");
    }
    const isLast = i === segments.length - 1;
    if (!isLast && !info.isDirectory()) {
      throw new ScratchPathError("Parent path component is not a directory");
    }
    if (isLast && info.isDirectory()) {
      throw new ScratchPathError("Output path is a directory");
    }
  }
}

export async function validateWorkerOutFilePath(
  sessionDir: string,
  relOutFile: string,
): Promise<{
  readonly normalizedRel: string;
  readonly scratchReal: string;
  readonly targetPath: string;
}> {
  const normalizedRel = validateScratchOutRelativePath(relOutFile);
  const scratchDir = path.join(sessionDir, "scratch");
  await mkdir(scratchDir, { recursive: true });
  const scratchReal = await realpath(scratchDir);
  const targetPath = path.resolve(scratchReal, normalizedRel);
  if (!isInsideRoot(scratchReal, targetPath)) {
    throw new ScratchPathError("Path outside scratch directory");
  }
  await assertSafeScratchComponents(scratchReal, normalizedRel.split("/"));
  return { normalizedRel, scratchReal, targetPath };
}

export async function writeWorkerOutFile(
  sessionDir: string,
  relOutFile: string,
  content: string,
): Promise<{
  readonly relativePath: string;
  readonly bytesWritten: number;
}> {
  const { normalizedRel, scratchReal, targetPath } =
    await validateWorkerOutFilePath(sessionDir, relOutFile);
  const parentDir = path.dirname(targetPath);
  await mkdir(parentDir, { recursive: true });
  const parentReal = await realpath(parentDir);
  if (parentReal !== scratchReal && !isInsideRoot(scratchReal, parentReal)) {
    throw new ScratchPathError("Path outside scratch directory");
  }
  const finalPath = path.join(parentReal, path.basename(targetPath));
  const existing = await lstat(finalPath).catch(() => null);
  if (existing?.isSymbolicLink() === true) {
    throw new ScratchPathError("Symlink path not allowed in scratch output");
  }
  if (existing?.isDirectory() === true) {
    throw new ScratchPathError("Output path is a directory");
  }

  const tmpPath = path.join(
    parentReal,
    `.${path.basename(targetPath)}.tmp.${crypto.randomUUID().slice(0, 8)}`,
  );
  try {
    await writeFile(tmpPath, content, "utf8");
    await rename(tmpPath, finalPath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => null);
    throw error;
  }

  return {
    relativePath: normalizedRel,
    bytesWritten: Buffer.byteLength(content, "utf8"),
  };
}

export type DelegateProgressInput = {
  readonly sessionId: string;
  readonly sessionDir?: string;
  readonly workload?: string;
  readonly onWorkerProgress?: (
    worker: ResearchWorkerState,
  ) => Promise<void> | void;
};

export function createResearchWorkerEmitter(
  store: FileSqliteSessionStore,
  sessionId: string,
  getStreamId: () => string | null,
): (worker: ResearchWorkerState) => Promise<void> {
  return async (worker) => {
    if (store.getSession(sessionId) === null) return;
    const streamId = getStreamId();
    await store.appendEvent({
      seq: store.nextSeq(sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      ...(streamId === null ? {} : { streamId }),
      timestamp: new Date().toISOString(),
      type: "research_worker_updated",
      worker,
    });
  };
}

export function resolveSessionDelegateOpts(
  store: FileSqliteSessionStore,
  input: DelegateProgressInput,
  getStreamId: () => string | null,
): {
  readonly sessionDir?: string;
  readonly onWorkerProgress?: (
    worker: ResearchWorkerState,
  ) => Promise<void> | void;
} {
  const hasSession = store.getSession(input.sessionId) !== null;
  const sessionDir =
    input.sessionDir ??
    (hasSession ? store.getSessionDir(input.sessionId) : undefined);
  const onWorkerProgress =
    input.onWorkerProgress ??
    (hasSession && input.workload !== "iris.heartbeat"
      ? createResearchWorkerEmitter(store, input.sessionId, getStreamId)
      : undefined);
  return {
    ...(sessionDir === undefined ? {} : { sessionDir }),
    ...(onWorkerProgress === undefined ? {} : { onWorkerProgress }),
  };
}
