import { Worker } from "node:worker_threads";
import { z } from "zod";
import type { Measurements } from "./evaluate.ts";
import {
  measureNonTsWorkspace,
  measureTsWorkspace,
  NON_TS_SUFFIX,
  workspaceOf,
  type WorkspaceInput,
} from "./measure.ts";
import { BudgetNumbersSchema, type BudgetNumbers } from "./schema.ts";

type Snapshot = Omit<WorkspaceInput, "workspace">;
type ScanEntry = readonly [
  string,
  BudgetNumbers | { readonly unmeasured: string },
];
const results = z.array(
  z.tuple([
    z.string(),
    z.union([BudgetNumbersSchema, z.strictObject({ unmeasured: z.string() })]),
  ]),
);

// Each dependency-cruiser instance measures one workspace at a time. Both
// threads use the full list for ownership, then scan only each owner's files.
export async function measureHalf(
  snapshot: Snapshot,
  offset: 0 | 1,
): Promise<ScanEntry[]> {
  const rows: ScanEntry[] = [];
  const owned = Map.groupBy(snapshot.tracked, (file) =>
    workspaceOf(file, snapshot.workspaces),
  );
  for (const [i, workspace] of snapshot.workspaces.entries()) {
    if (i % 2 !== offset) continue;
    const input = {
      repoRoot: snapshot.repoRoot,
      workspace,
      workspaces: [workspace],
      tracked: new Set(owned.get(workspace)),
    };
    const tsResult = await measureTsWorkspace(input);
    if ("unmeasured" in tsResult) {
      const nonTs = await measureNonTsWorkspace({
        ...input,
        includeManifest: true,
      });
      rows.push([workspace, nonTs ?? tsResult]);
    } else {
      rows.push([workspace, tsResult]);
      const nonTs = await measureNonTsWorkspace({
        ...input,
        includeManifest: false,
      });
      if (nonTs !== undefined)
        rows.push([`${workspace}${NON_TS_SUFFIX}`, nonTs]);
    }
  }
  return rows;
}

function receive(worker: Worker) {
  return new Promise<unknown>((resolve, reject) => {
    const replies: unknown[] = [];
    worker.on("message", (message: unknown) => {
      replies.push(message);
    });
    worker.once("error", reject);
    worker.once("messageerror", reject);
    worker.once("exit", (code) => {
      if (code !== 0 || replies.length !== 1) {
        reject(
          new Error(
            `Budget worker exited with code ${String(code)} and ${String(replies.length)} replies`,
          ),
        );
      } else {
        resolve(replies[0]);
      }
    });
  });
}

/** Only the caller evaluates budgets and writes files, after both scans pass. */
export async function measureWorkspaces(
  input: Snapshot,
): Promise<Measurements> {
  const workspaces = input.workspaces.toSorted();
  const snapshot = { ...input, workspaces };
  const worker = new Worker(new URL("scan-worker.ts", import.meta.url), {
    workerData: snapshot,
  });
  try {
    const [local, reply] = await Promise.all([
      measureHalf(snapshot, 0),
      receive(worker),
    ]);
    const remote = results.parse(reply);
    const all = [...local, ...remote].toSorted(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    const numbers = new Map<string, BudgetNumbers>();
    const unmeasured = new Map<string, string>();
    for (const [key, value] of all) {
      if ("unmeasured" in value) unmeasured.set(key, value.unmeasured);
      else numbers.set(key, value);
    }
    return { numbers, unmeasured };
  } finally {
    await worker.terminate();
  }
}
