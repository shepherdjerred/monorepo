import { createAgentsClient } from "#lib/agent/client-config.ts";
import { runAgentDaemonLoop, runAgentDaemonOnce } from "#lib/agent/daemon.ts";
import { createFleetHeartbeatSchedule } from "#lib/agent/daemon/fleet-heartbeat-schedule.ts";
import { HerdrClient } from "#lib/agent/herdr.ts";
import type { defaultAgentReporterPaths } from "#lib/agent/state.ts";
import { emitFleetHeartbeat } from "#lib/llm/fleet-heartbeat.ts";
import { resolveGatewayProxyPaths } from "#lib/llm/proxy-env.ts";

export async function runDaemonAction(options: {
  readonly agentsUrl: string | undefined;
  readonly once: boolean;
  readonly json: boolean;
  readonly intervalSec: number;
  readonly paths: ReturnType<typeof defaultAgentReporterPaths>;
}): Promise<void> {
  const client = await createAgentsClient({ baseUrl: options.agentsUrl });
  const deps = { herdr: new HerdrClient(), client, paths: options.paths };
  if (options.once) {
    const report = await runAgentDaemonOnce(deps);
    console.log(
      options.json
        ? JSON.stringify(report)
        : `agent-reporter tick: ${String(report.terminalsScanned)} terminals scanned, ${String(report.entriesSent)} reported, ${String(report.vanishedCount)} vanished`,
    );
    return;
  }
  await runAgentDaemonLoop(deps, {
    intervalSec: options.intervalSec,
    fleetHeartbeat: createFleetHeartbeatSchedule({
      send: (signal) =>
        emitFleetHeartbeat(resolveGatewayProxyPaths(), undefined, { signal }),
      log: (line) => {
        console.error(line);
      },
    }),
    onError: (error) => {
      console.error(
        `agent-reporter tick error: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });
}
