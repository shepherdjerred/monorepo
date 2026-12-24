import { afterAll, afterEach, expect, test } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:net";
import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from "node:child_process";
import {
  Client,
  Connection,
  ScheduleOverlapPolicy,
  WorkflowIdConflictPolicy,
  WorkflowIdReusePolicy,
} from "@temporalio/client";
import { NativeConnection, Worker } from "@temporalio/worker";
import {
  acquireTemporalTendLease,
  type TemporalTendLeaseHandle,
  TemporalTendLeaseSchema,
} from "@shepherdjerred/script-kit/temporal-tend-lease.ts";
import {
  SCOUT_WORKFLOW_NAMES,
  scoutReportTaskQueue,
  scoutTaskQueues,
} from "#src/identifiers.ts";
import { scoutPrematchDiscoveryInputCodec } from "#src/workflow-contracts.ts";
import { workflowBundleFor } from "#src/workflows/testing/test-bundle.ts";

const repositoryRoot = path.resolve(import.meta.dirname, "../../../../../..");
const workflowsPath = new URL("index.ts", import.meta.url).pathname;
const temporalExecutable = execFileSync("mise", ["which", "temporal"], {
  cwd: repositoryRoot,
  encoding: "utf8",
  windowsHide: true,
}).trim();

type RunningWorkerSet = {
  workers: Worker[];
  runs: Promise<void>[];
};

type TestRuntime = {
  server: ChildProcess;
  connection: Connection | undefined;
  nativeConnection: NativeConnection | undefined;
  client: Client | undefined;
  workers: RunningWorkerSet;
  directory: string;
  lease: TemporalTendLeaseHandle;
  address: string;
  port: number;
};

let runtime: TestRuntime | undefined;
const activeServers = new Set<ChildProcess>();
const activeDirectories = new Set<string>();
const activeLeases = new Set<TemporalTendLeaseHandle>();
const serverOutput = new WeakMap<ChildProcess, string>();
const serverClosed = new WeakMap<ChildProcess, Promise<void>>();
const REPORTED_OUTPUT_LENGTH = 4000;

function signalServerGroup(server: ChildProcess, signal: NodeJS.Signals): void {
  if (server.pid !== undefined) {
    try {
      process.kill(-server.pid, signal);
      return;
    } catch {
      // Fall back to direct child kill if the process group already exited.
    }
  }
  try {
    server.kill(signal);
  } catch {
    // Child already exited.
  }
}

process.once("exit", () => {
  for (const server of activeServers) {
    if (server.exitCode === null) {
      signalServerGroup(server, "SIGKILL");
    }
  }
  activeServers.clear();
  for (const lease of activeLeases) {
    spawnSync("rm", ["-f", "--", lease.leasePath], {
      stdio: "ignore",
      windowsHide: true,
    });
  }
  activeLeases.clear();
  for (const dir of activeDirectories) {
    spawnSync("rm", ["-rf", "--", dir], { stdio: "ignore", windowsHide: true });
  }
  activeDirectories.clear();
});

async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Could not allocate a local Temporal test port");
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });
  return address.port;
}

function startServer(port: number, databasePath: string) {
  const child = spawn(
    temporalExecutable,
    [
      "--disable-config-file",
      "server",
      "start-dev",
      "--namespace",
      "dev",
      "--headless",
      "--ip",
      "127.0.0.1",
      "--port",
      port.toString(),
      "--db-filename",
      databasePath,
    ],
    {
      cwd: repositoryRoot,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  activeServers.add(child);
  serverOutput.set(child, "");
  // "exit" can fire before the last output arrives; "close" cannot.
  serverClosed.set(
    child,
    new Promise((resolve) => {
      child.once("close", () => {
        resolve();
      });
    }),
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      serverOutput.set(child, (serverOutput.get(child) ?? "") + chunk);
    });
  }
  child.once("exit", () => {
    activeServers.delete(child);
  });
  return child;
}

/**
 * A Go crash names its cause on the first line and then prints long stack
 * traces, so report from that line. Without a crash, the last lines matter.
 */
function reportedOutput(server: ChildProcess): string {
  const output = serverOutput.get(server) ?? "";
  const crash = output.search(/^(?:panic|fatal error|SIG[A-Z]+|Error): /mu);
  return crash === -1
    ? output.slice(-REPORTED_OUTPUT_LENGTH)
    : output.slice(crash, crash + REPORTED_OUTPUT_LENGTH);
}

function hasServerStopped(server: ChildProcess): boolean {
  return server.exitCode !== null || server.signalCode !== null;
}

async function connectEventually(
  address: string,
  server: ChildProcess,
): Promise<Connection> {
  const deadline = Date.now() + 20_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (hasServerStopped(server)) {
      const reason =
        server.exitCode === null
          ? `signal ${String(server.signalCode)}`
          : server.exitCode.toString();
      await serverClosed.get(server);
      throw new Error(
        `Temporal dev server exited with ${reason}. Server output:\n${reportedOutput(server)}`,
      );
    }
    try {
      return await Connection.connect({ address, connectTimeout: 500 });
    } catch (error: unknown) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(
    `Temporal dev server did not become ready. Server output:\n${reportedOutput(server)}`,
    { cause: lastError },
  );
}

async function stopServer(server: ChildProcess): Promise<void> {
  if (hasServerStopped(server)) {
    activeServers.delete(server);
    return;
  }
  signalServerGroup(server, "SIGTERM");
  const exitedGracefully = await new Promise<boolean>((resolve) => {
    const timeout = setTimeout(() => {
      resolve(false);
    }, 5000);
    server.once("exit", () => {
      clearTimeout(timeout);
      resolve(true);
    });
  });
  if (!exitedGracefully && !hasServerStopped(server)) {
    signalServerGroup(server, "SIGKILL");
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Temporal dev server did not stop after SIGKILL"));
      }, 5000);
      server.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
  activeServers.delete(server);
}

async function startWorkers(input: {
  connection: NativeConnection;
  reportRuns: string[];
  matchRuns: string[];
  blockMatch: Promise<unknown>;
}): Promise<RunningWorkerSet> {
  const queues = scoutTaskQueues("dev");
  const workers = [
    await Worker.create({
      connection: input.connection,
      namespace: "dev",
      taskQueue: queues.workflow,
      workflowBundle: await workflowBundleFor(workflowsPath),
    }),
    await Worker.create({
      connection: input.connection,
      namespace: "dev",
      taskQueue: queues.realtime,
      activities: {
        discoverPrematchGames: async (activityInput: { stage: string }) => {
          input.matchRuns.push(activityInput.stage);
          await input.blockMatch;
          return { games: [], complete: true };
        },
        runPrematchMaintenance: () => Promise.resolve(),
      },
    }),
    await Worker.create({
      connection: input.connection,
      namespace: "dev",
      taskQueue: queues.background,
      activities: {
        runReport: (activityInput: { reportId: string }) => {
          input.reportRuns.push(activityInput.reportId);
        },
      },
    }),
    await Worker.create({
      connection: input.connection,
      namespace: "dev",
      taskQueue: scoutReportTaskQueue("dev"),
      activities: {
        runReport: (activityInput: { reportId: string }) => {
          input.reportRuns.push(activityInput.reportId);
        },
      },
    }),
  ];
  const runs = workers.map(async (worker) => {
    await worker.run();
  });
  await Promise.all(
    workers.map(async (worker) => {
      await expect.poll(() => worker.getState()).toBe("RUNNING");
    }),
  );
  return { workers, runs };
}

async function stopWorkers(workerSet: RunningWorkerSet): Promise<void> {
  for (const worker of workerSet.workers) {
    if (worker.getState() === "RUNNING") worker.shutdown();
  }
  await Promise.all(workerSet.runs);
}

async function cleanupRuntime(): Promise<void> {
  const errors: unknown[] = [];
  const attempt = async (step: () => Promise<unknown>): Promise<void> => {
    try {
      await step();
    } catch (error: unknown) {
      errors.push(error);
    }
  };

  const active = runtime;
  runtime = undefined;
  if (active !== undefined) {
    await attempt(() => stopWorkers(active.workers));
    await attempt(async () => {
      await active.nativeConnection?.close();
    });
    await attempt(async () => {
      await active.connection?.close();
    });
    await attempt(() => stopServer(active.server));
    await attempt(async () => {
      await active.lease.release();
      activeLeases.delete(active.lease);
    });
    await attempt(async () => {
      await rm(active.directory, { recursive: true, force: true });
      activeDirectories.delete(active.directory);
    });
  }
  for (const server of activeServers) {
    await attempt(() => stopServer(server));
  }
  for (const lease of activeLeases) {
    await attempt(async () => {
      await lease.release();
      activeLeases.delete(lease);
    });
  }
  for (const dir of activeDirectories) {
    await attempt(async () => {
      await rm(dir, { recursive: true, force: true });
      activeDirectories.delete(dir);
    });
  }
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(
      errors,
      "Failed to clean up Temporal test runtime",
    );
  }
}

async function createAndVerifyTemporalLease(
  address: string,
): Promise<TemporalTendLeaseHandle> {
  const lease = await acquireTemporalTendLease(address);
  activeLeases.add(lease);
  const persistedLease = TemporalTendLeaseSchema.parse(
    JSON.parse(await readFile(lease.leasePath, "utf8")),
  );
  expect(persistedLease.target).toBe(address);
  expect(persistedLease.ownerPid).toBe(process.pid);
  return lease;
}

afterEach(async () => {
  await cleanupRuntime();
});

afterAll(async () => {
  await cleanupRuntime();
});

test("real server preserves IDs, catches up Schedules, survives outages, and replays history", async () => {
  const directory = await mkdtemp(
    path.join(tmpdir(), "scout-temporal-real-server-"),
  );
  activeDirectories.add(directory);
  const port = await unusedPort();
  const address = `127.0.0.1:${port.toString()}`;
  const lease = await createAndVerifyTemporalLease(address);
  const databasePath = path.join(directory, "temporal.db");
  let server = startServer(port, databasePath);
  const runtimeState: TestRuntime = {
    server,
    connection: undefined,
    nativeConnection: undefined,
    client: undefined,
    workers: { workers: [], runs: [] },
    directory,
    lease,
    address,
    port,
  };
  runtime = runtimeState;

  let connection = await connectEventually(address, server);
  runtimeState.connection = connection;
  let nativeConnection = await NativeConnection.connect({ address });
  runtimeState.nativeConnection = nativeConnection;
  let client = new Client({ connection, namespace: "dev" });
  runtimeState.client = client;
  const reportRuns: string[] = [];
  const matchRuns: string[] = [];
  const matchGate = Promise.withResolvers<null>();
  let workers = await startWorkers({
    connection: nativeConnection,
    reportRuns,
    matchRuns,
    blockMatch: matchGate.promise,
  });
  runtimeState.workers = workers;

  const duplicateOptions = {
    workflowId: "scout-dev-prematch-poll-duplicate",
    workflowIdReusePolicy: WorkflowIdReusePolicy.REJECT_DUPLICATE,
    workflowIdConflictPolicy: WorkflowIdConflictPolicy.USE_EXISTING,
    taskQueue: scoutTaskQueues("dev").workflow,
    args: [scoutPrematchDiscoveryInputCodec.serialize({ stage: "dev" })],
  } as const;
  const first = await client.workflow.start(
    SCOUT_WORKFLOW_NAMES.prematchDiscovery,
    duplicateOptions,
  );
  await expect.poll(() => matchRuns, { timeout: 20_000 }).toEqual(["dev"]);
  const duplicate = await client.workflow.start(
    SCOUT_WORKFLOW_NAMES.prematchDiscovery,
    duplicateOptions,
  );
  expect(duplicate.workflowId).toBe(first.workflowId);
  matchGate.resolve(null);
  await expect(first.result()).resolves.toMatchObject({
    data: { status: "completed" },
  });
  expect(matchRuns).toEqual(["dev"]);

  const replayHistory = await first.fetchHistory();
  await Worker.runReplayHistory(
    { workflowBundle: await workflowBundleFor(workflowsPath) },
    replayHistory,
  );

  await stopWorkers(workers);
  workers = { workers: [], runs: [] };
  runtimeState.workers = workers;
  const pending = await client.workflow.start(SCOUT_WORKFLOW_NAMES.reportRun, {
    workflowId: "scout-dev-manual-report-worker-restart",
    taskQueue: scoutTaskQueues("dev").workflow,
    args: [
      {
        stage: "dev",
        reportId: "11",
        revision: 1,
        runId: "101",
        source: "manual",
      },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(reportRuns).toEqual([]);
  workers = await startWorkers({
    connection: nativeConnection,
    reportRuns,
    matchRuns,
    blockMatch: Promise.resolve(),
  });
  runtimeState.workers = workers;
  await expect(pending.result()).resolves.toBe("completed");
  expect(reportRuns).toEqual(["11"]);

  await client.schedule.create({
    scheduleId: "scout-dev-real-server-catchup",
    spec: { intervals: [{ every: 1000 }] },
    action: {
      type: "startWorkflow",
      workflowType: SCOUT_WORKFLOW_NAMES.reportRun,
      taskQueue: scoutTaskQueues("dev").workflow,
      args: [
        {
          stage: "dev",
          reportId: "12",
          revision: 1,
          source: "schedule",
        },
      ],
    },
    policies: {
      overlap: ScheduleOverlapPolicy.BUFFER_ONE,
      catchupWindow: 60_000,
      pauseOnFailure: false,
    },
  });
  await expect
    .poll(() => reportRuns.includes("12"), { timeout: 5000 })
    .toBe(true);

  await stopWorkers(workers);
  workers = { workers: [], runs: [] };
  runtimeState.workers = workers;
  const beforeWorkerOutage = reportRuns.filter((id) => id === "12").length;
  await new Promise((resolve) => setTimeout(resolve, 2500));
  workers = await startWorkers({
    connection: nativeConnection,
    reportRuns,
    matchRuns,
    blockMatch: Promise.resolve(),
  });
  runtimeState.workers = workers;
  await expect
    .poll(() => reportRuns.filter((id) => id === "12").length, {
      timeout: 10_000,
    })
    .toBeGreaterThan(beforeWorkerOutage);
  await client.schedule.getHandle("scout-dev-real-server-catchup").delete();

  // Isolate server-outage catch-up from the buffered action created during the
  // Worker-outage case above. This Schedule's complete publication window is
  // while the server is down, so the only way its action can run is Temporal's
  // persisted catch-up processing after restart.
  const outageWindowStart = new Date(Date.now() + 1000);
  await client.schedule.create({
    scheduleId: "scout-dev-real-server-outage-catchup",
    spec: {
      intervals: [{ every: 1000 }],
      startAt: outageWindowStart,
    },
    action: {
      type: "startWorkflow",
      workflowType: SCOUT_WORKFLOW_NAMES.reportRun,
      taskQueue: scoutTaskQueues("dev").workflow,
      args: [
        {
          stage: "dev",
          reportId: "13",
          revision: 1,
          source: "schedule",
        },
      ],
    },
    policies: {
      overlap: ScheduleOverlapPolicy.BUFFER_ONE,
      catchupWindow: 60_000,
      pauseOnFailure: false,
    },
  });

  await stopWorkers(workers);
  workers = { workers: [], runs: [] };
  runtimeState.workers = workers;
  await nativeConnection.close();
  runtimeState.nativeConnection = undefined;
  await connection.close();
  runtimeState.connection = undefined;
  await stopServer(server);
  await new Promise((resolve) => setTimeout(resolve, 3000));
  server = startServer(port, databasePath);
  runtimeState.server = server;
  connection = await connectEventually(address, server);
  runtimeState.connection = connection;
  nativeConnection = await NativeConnection.connect({ address });
  runtimeState.nativeConnection = nativeConnection;
  client = new Client({ connection, namespace: "dev" });
  runtimeState.client = client;
  const restoredSchedule = await client.schedule
    .getHandle("scout-dev-real-server-outage-catchup")
    .describe();
  expect(restoredSchedule.state.paused).toBe(false);
  const beforeServerOutage = reportRuns.filter((id) => id === "13").length;
  workers = await startWorkers({
    connection: nativeConnection,
    reportRuns,
    matchRuns,
    blockMatch: Promise.resolve(),
  });
  runtimeState.workers = workers;
  await expect
    .poll(() => reportRuns.filter((id) => id === "13").length, {
      timeout: 10_000,
    })
    .toBeGreaterThan(beforeServerOutage);
  await client.schedule
    .getHandle("scout-dev-real-server-outage-catchup")
    .delete();
}, 90_000);
