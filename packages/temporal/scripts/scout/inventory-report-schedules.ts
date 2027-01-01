/** Read-only inventory of source-defined, report-registered, and live schedules. */
import { withTemporalClient } from "#scripts/temporal-client.ts";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import { REPORT_SCHEDULE_REGISTRY } from "#shared/reports/report-registry.ts";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";

type LiveScheduleInventory = {
  scheduleId: string;
  paused: boolean;
  sourceDefined: boolean;
  reportRegistered: boolean;
  memo: Record<string, unknown> | undefined;
};

async function main(): Promise<void> {
  const namespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
  await withTemporalClient({ namespace }, async (client) => {
    const sourceSchedules = SCHEDULES.filter(
      (schedule) => namespace === "dev" || schedule.namespace === namespace,
    );
    const sourceById = new Map(
      sourceSchedules.map((schedule) => [schedule.id, schedule]),
    );
    const reportIds = new Set(
      REPORT_SCHEDULE_REGISTRY.map((registration) => registration.scheduleId),
    );
    const live: LiveScheduleInventory[] = [];

    for await (const schedule of client.schedule.list()) {
      live.push({
        scheduleId: schedule.scheduleId,
        paused: schedule.state.paused,
        sourceDefined: sourceById.has(schedule.scheduleId),
        reportRegistered: reportIds.has(schedule.scheduleId),
        memo: schedule.memo,
      });
    }

    live.sort((left, right) => left.scheduleId.localeCompare(right.scheduleId));
    const liveIds = new Set(live.map((schedule) => schedule.scheduleId));
    const sourceOnly = sourceSchedules
      .filter((schedule) => !liveIds.has(schedule.id))
      .map((schedule) => ({
        scheduleId: schedule.id,
        workflowType: schedule.workflowType,
        reportRegistered: reportIds.has(schedule.id),
      }));
    const liveOnly = live.filter((schedule) => !schedule.sourceDefined);

    console.warn(
      JSON.stringify(
        {
          observedAt: new Date().toISOString(),
          namespace,
          live,
          liveOnly,
          sourceOnly,
        },
        undefined,
        2,
      ),
    );
  });
}

void (async (): Promise<void> => {
  try {
    await main();
  } catch (error: unknown) {
    console.error(error);
    process.exit(1);
  }
})();
