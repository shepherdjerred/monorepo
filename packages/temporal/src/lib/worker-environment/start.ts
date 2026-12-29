/** The worker imports this first, before any module that can start a process. */
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { parseWorkerRole } from "#shared/infra/worker-role.ts";
import { keepEnvironmentPrivate } from "./guard.ts";

if (!process.argv.includes("--smoke")) {
  keepEnvironmentPrivate(
    parseWorkerRole(Bun.env["TEMPORAL_WORKER_ROLE"]),
    parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]),
  );
}
