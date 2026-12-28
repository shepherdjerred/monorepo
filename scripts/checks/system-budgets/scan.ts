import { Worker } from "node:worker_threads";
import { z } from "zod";
import type { Measurements } from "./evaluate.ts";
import { measureWorkspace, type WorkspaceInput } from "./measure.ts";
import { BudgetNumbersSchema, type BudgetNumbers } from "./schema.ts";

type Snapshot = Omit<WorkspaceInput, "workspace">;
const results = z.array(
  z.tuple([
    z.string(),
    z.union([BudgetNumbersSchema, z.strictObject({ unmeasured: z.string() })]),
  ]),
);

// Each dependency-cruiser instance measures one workspace at a time. Both
// threads need the full list to assign nested files to the deepest workspace.
export async function measureHalf(snapshot: Snapshot, offset: 0 | 1) {
  const rows = [];
  for (const [i, workspace] of snapshot.workspaces.entries()) {
    if (i % 2 !== offset) continue;
    const value = await measureWorkspace({ ...snapshot, workspace });
    rows.push([workspace, value] as const);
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
    const numbers = new Map<string, BudgetNumbers>();
    const unmeasured = new Map<string, string>();
    if (local.length + remote.length !== workspaces.length)
      throw new Error("Unexpected number of workspace measurements");
    for (const [i, workspace] of workspaces.entries()) {
      const row = (i % 2 === 0 ? local : remote)[Math.floor(i / 2)];
      if (row?.[0] !== workspace)
        throw new Error(`Missing or misplaced measurement for ${workspace}`);
      const value = row[1];
      if ("unmeasured" in value) unmeasured.set(workspace, value.unmeasured);
      else numbers.set(workspace, value);
    }
    return { numbers, unmeasured };
  } finally {
    await worker.terminate();
  }
}
