import type {
  HotNonCodeFileObservation,
  VerifyRunDiagnostic,
} from "./types.ts";

const TRACKED_DOC_PATTERN = /(?:^|\/)(?:README|AGENTS|CLAUDE)\.md$/u;

/** True when a repo/package-relative path is a tracked non-code/doc/test file. */
export function isNonCodeDocOrTestFile(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").replace(/^\.\//u, "");
  return (
    TRACKED_DOC_PATTERN.test(normalized) || normalized.endsWith(".test.ts")
  );
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid];
  if (upper === undefined) return null;
  if (sorted.length % 2 === 1) return upper;
  const lower = sorted[mid - 1];
  return lower === undefined ? upper : (lower + upper) / 2;
}

export function nearestRankPercentile(
  values: readonly number[],
  fraction: number,
): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * fraction) - 1),
  );
  return sorted[index] ?? null;
}

/** Exact union duration in milliseconds across potentially overlapping intervals. */
export function mergeTimeIntervalsMs(
  intervals: readonly { readonly startMs: number; readonly endMs: number }[],
): number {
  const valid = intervals
    .filter(
      (entry) =>
        Number.isFinite(entry.startMs) &&
        Number.isFinite(entry.endMs) &&
        entry.endMs > entry.startMs,
    )
    .toSorted(
      (left, right) => left.startMs - right.startMs || left.endMs - right.endMs,
    );
  let totalMs = 0;
  let currentStart: number | null = null;
  let currentEnd = 0;
  for (const entry of valid) {
    if (currentStart === null) {
      currentStart = entry.startMs;
      currentEnd = entry.endMs;
      continue;
    }
    if (entry.startMs <= currentEnd) {
      currentEnd = Math.max(currentEnd, entry.endMs);
    } else {
      totalMs += currentEnd - currentStart;
      currentStart = entry.startMs;
      currentEnd = entry.endMs;
    }
  }
  return currentStart === null
    ? totalMs
    : totalMs + (currentEnd - currentStart);
}

export function collectMissDurationsByTask(
  runs: readonly VerifyRunDiagnostic[],
): Map<string, number[]> {
  const byTask = new Map<string, number[]>();
  for (const run of runs) {
    for (const task of run.tasks) {
      if (task.status !== "MISS") continue;
      const durations = byTask.get(task.taskId) ?? [];
      durations.push(Math.max(0, task.durationSeconds));
      byTask.set(task.taskId, durations);
    }
  }
  return byTask;
}

function qualifyTrackedInputPath(taskId: string, relativePath: string): string {
  const cleanPath = relativePath.replaceAll("\\", "/").replace(/^\.\//u, "");
  if (taskId.startsWith("//#")) {
    return cleanPath;
  }
  const hashIndex = taskId.lastIndexOf("#");
  if (hashIndex <= 0) {
    return cleanPath;
  }
  return `${taskId.slice(0, hashIndex)}/${cleanPath}`;
}

function addSetEntry<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const existing = map.get(key) ?? new Set<V>();
  existing.add(value);
  map.set(key, existing);
}

type TaskGraphAccumulator = {
  readonly allTasks: Set<string>;
  readonly dependents: Map<string, Set<string>>;
  readonly directTasksByFile: Map<string, Set<string>>;
  readonly globalFiles: Set<string>;
  readonly lastHashByFile: Map<string, string>;
  readonly invalidationsByFile: Map<string, number>;
};

function recordTaskInputs(
  task: VerifyRunDiagnostic["tasks"][number],
  acc: TaskGraphAccumulator,
  runFileHashes: Map<string, string>,
): void {
  acc.allTasks.add(task.taskId);
  for (const dependency of task.dependencies) {
    addSetEntry(acc.dependents, dependency, task.taskId);
  }
  for (const [relPath, hash] of Object.entries(task.trackedInputHashes)) {
    if (!isNonCodeDocOrTestFile(relPath)) continue;
    const qualified = qualifyTrackedInputPath(task.taskId, relPath);
    addSetEntry(acc.directTasksByFile, qualified, task.taskId);
    runFileHashes.set(qualified, hash);
  }
}

function recordRunHashTransitions(
  runFileHashes: ReadonlyMap<string, string>,
  acc: TaskGraphAccumulator,
): void {
  for (const [file, hash] of runFileHashes) {
    const previous = acc.lastHashByFile.get(file);
    if (previous !== undefined && previous !== hash) {
      acc.invalidationsByFile.set(
        file,
        (acc.invalidationsByFile.get(file) ?? 0) + 1,
      );
    }
    acc.lastHashByFile.set(file, hash);
  }
}

function collectTaskGraphAndInvalidations(
  chronologicalRuns: readonly VerifyRunDiagnostic[],
): TaskGraphAccumulator {
  const acc: TaskGraphAccumulator = {
    allTasks: new Set<string>(),
    dependents: new Map<string, Set<string>>(),
    directTasksByFile: new Map<string, Set<string>>(),
    globalFiles: new Set<string>(),
    lastHashByFile: new Map<string, string>(),
    invalidationsByFile: new Map<string, number>(),
  };

  for (const run of chronologicalRuns) {
    const runFileHashes = new Map<string, string>();
    for (const [file, hash] of Object.entries(run.globalTrackedInputHashes)) {
      if (!isNonCodeDocOrTestFile(file)) continue;
      acc.globalFiles.add(file);
      runFileHashes.set(file, hash);
    }
    for (const task of run.tasks) {
      recordTaskInputs(task, acc, runFileHashes);
    }
    recordRunHashTransitions(runFileHashes, acc);
  }
  return acc;
}

function reachableTasks(
  roots: Iterable<string>,
  dependents: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const visited = new Set<string>();
  const stack = [...roots];
  for (
    let current = stack.pop();
    current !== undefined;
    current = stack.pop()
  ) {
    if (visited.has(current)) continue;
    visited.add(current);
    for (const next of dependents.get(current) ?? []) {
      stack.push(next);
    }
  }
  return visited;
}

/** Derives weekly CPU-minute invalidation cost per tracked doc/test file from diagnostics runs. */
export function deriveHotNonCodeFiles(
  runs: readonly VerifyRunDiagnostic[],
  windowDays: number,
): HotNonCodeFileObservation[] {
  if (runs.length < 2 || windowDays <= 0) return [];
  const chronological = runs.toSorted(
    (left, right) =>
      left.startedAtMs - right.startedAtMs || left.pipeline - right.pipeline,
  );
  const missDurations = collectMissDurationsByTask(chronological);
  const missCostSeconds = new Map<string, number>();
  for (const [taskId, durations] of missDurations) {
    missCostSeconds.set(taskId, median(durations) ?? 0);
  }
  const graph = collectTaskGraphAndInvalidations(chronological);
  const observations: HotNonCodeFileObservation[] = [];

  for (const [file, invalidations] of graph.invalidationsByFile) {
    const roots = graph.globalFiles.has(file)
      ? graph.allTasks
      : (graph.directTasksByFile.get(file) ?? new Set<string>());
    const reached = reachableTasks(roots, graph.dependents);
    let secondsPerEdit = 0;
    for (const taskId of reached) {
      secondsPerEdit += missCostSeconds.get(taskId) ?? 0;
    }
    const cpuMinutesPerEdit = secondsPerEdit / 60;
    const weeklyCpuMinutes =
      (invalidations * cpuMinutesPerEdit * 7) / windowDays;
    observations.push({
      file,
      invalidations,
      affectedTasks: reached.size,
      cpuMinutesPerEdit,
      weeklyCpuMinutes,
    });
  }
  return observations.toSorted(
    (left, right) =>
      right.weeklyCpuMinutes - left.weeklyCpuMinutes ||
      left.file.localeCompare(right.file),
  );
}
