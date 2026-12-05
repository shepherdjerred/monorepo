import { CronExpressionParser } from "cron-parser";

/**
 * Calculate appropriate monitoring window and alert settings from a cron expression
 */
export function calculateMonitoringFromCron(cronExpression: string): {
  noBackupWindow: string;
  alertFor: string;
  severity: "critical" | "warning" | "info";
} {
  // Parse the cron expression
  const interval = CronExpressionParser.parse(cronExpression);

  // Calculate the next 3 execution times to determine the typical interval
  const exec1 = interval.next().toDate();
  const exec2 = interval.next().toDate();
  const exec3 = interval.next().toDate();

  // Calculate average interval between executions in milliseconds
  const intervals = [
    exec2.getTime() - exec1.getTime(),
    exec3.getTime() - exec2.getTime(),
  ];
  const avgIntervalMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;

  // Convert to hours
  const avgIntervalHours = avgIntervalMs / (1000 * 60 * 60);

  // Calculate monitoring window: 1.4x the interval (with buffer)
  // This ensures we catch missed backups while avoiding false positives
  const monitoringWindowHours = Math.ceil(avgIntervalHours * 1.4);

  // Determine the format for the monitoring window
  let noBackupWindow: string;
  let alertFor: string;
  let severity: "critical" | "warning" | "info";

  if (monitoringWindowHours < 48) {
    // Less than 2 days - use hours
    noBackupWindow = `${String(monitoringWindowHours)}h`;
    alertFor = "1h";
    severity = "critical";
  } else if (monitoringWindowHours < 24 * 14) {
    // Less than 2 weeks - use days
    const days = Math.ceil(monitoringWindowHours / 24);
    noBackupWindow = `${String(days)}d`;
    alertFor = `${String(Math.min(6, Math.ceil(days / 4)))}h`;
    severity = "critical";
  } else {
    // More than 2 weeks - use days, lower severity
    const days = Math.ceil(monitoringWindowHours / 24);
    noBackupWindow = `${String(days)}d`;
    alertFor = `${String(Math.min(24, Math.ceil(days / 4)))}h`;
    severity = "warning";
  }

  return {
    noBackupWindow,
    alertFor,
    severity,
  };
}
