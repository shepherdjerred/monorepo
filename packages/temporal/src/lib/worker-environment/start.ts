/**
 * The worker imports this first: it takes the gateway keys out of the
 * environment and closes `/proc` before any other module can start a process.
 */
import "@shepherdjerred/llm-runtime/take-workload-keys";
import { hideWorkerEnvironment } from "./guard.ts";

await hideWorkerEnvironment();
