import { runRwfRecordingArchiveWorkflow } from "./rwf-recording-archive.ts";
import { runStormPlotReconciliationWorkflow } from "./storm-plots.ts";
import { stormSeasonalCalendar } from "./storm-seasonal-calendar.ts";
import { runStormFountainReconciliationWorkflow } from "./storm-seasonal-fountain.ts";
import { runStormSeasonalWorldReconciliationWorkflow } from "./storm-seasonal-world.ts";

export const stormHomelabWorkflows = {
  runRwfRecordingArchiveWorkflow,
  runStormPlotReconciliationWorkflow,
  stormSeasonalCalendar,
  runStormFountainReconciliationWorkflow,
  runStormSeasonalWorldReconciliationWorkflow,
};
