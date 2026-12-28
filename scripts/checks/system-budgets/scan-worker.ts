import { parentPort, workerData } from "node:worker_threads";
import { z } from "zod";
import { measureHalf } from "./scan.ts";

if (parentPort === null) throw new Error("Expected a budget worker thread");
const snapshot = z
  .strictObject({
    repoRoot: z.string(),
    workspaces: z.array(z.string()),
    tracked: z.set(z.string()),
  })
  .parse(workerData);
parentPort.postMessage(await measureHalf(snapshot, 1));
