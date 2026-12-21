import {
  ownsGoldenSnapshot,
  RAM_GOLDEN,
  type CiWorkspaceGoldenClient,
} from "#activities/maintenance/ci-workspace-golden.ts";
import { DELETE_POLL_MS } from "./ci-workspace-golden-ram-space.ts";

type RetirementClient = Pick<
  CiWorkspaceGoldenClient,
  "listSnapshots" | "referencedSnapshots" | "deleteSnapshot" | "getSnapshot"
>;
type RetirementResult =
  | { status: "ready"; deleted: string[] }
  | { status: "deferred"; reason: string };

const SNAPSHOT_DELETE_POLL_ATTEMPTS = 12;

/** Retire only snapshots no Pending or Bound claim still names. */
export async function retireGoldenSnapshots(
  client: RetirementClient,
  wait: (ms: number) => Promise<void>,
  heartbeat: (progress: Record<string, unknown>) => void,
): Promise<RetirementResult> {
  const listed = await client.listSnapshots();
  const snapshots = listed.filter((entry) =>
    ownsGoldenSnapshot(RAM_GOLDEN, entry.name),
  );
  const referenced = await client.referencedSnapshots();
  const inUse = snapshots.filter((entry) => referenced.has(entry.name));
  if (inUse.length > 0)
    return {
      status: "deferred",
      reason: `RAM golden snapshot still used by ${inUse.map((entry) => entry.name).join(", ")}`,
    };
  for (const entry of snapshots)
    if (!entry.deleting) {
      await client.deleteSnapshot(entry.name);
      heartbeat({ deletingSnapshot: entry.name });
    }
  for (let attempt = 0; attempt < SNAPSHOT_DELETE_POLL_ATTEMPTS; attempt++) {
    const remaining = await Promise.all(
      snapshots.map(async (entry) => ({
        name: entry.name,
        snapshot: await client.getSnapshot(entry.name),
      })),
    );
    const pending = remaining.filter((entry) => entry.snapshot !== null);
    if (pending.length === 0)
      return { status: "ready", deleted: snapshots.map((entry) => entry.name) };
    heartbeat({ awaitingSnapshots: pending.map((entry) => entry.name) });
    await wait(DELETE_POLL_MS);
  }
  return {
    status: "deferred",
    reason: "RAM golden snapshots are still deleting",
  };
}
