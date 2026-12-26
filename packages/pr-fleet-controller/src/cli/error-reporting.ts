import {
  reportCliError,
  runCliWithErrorReporting,
} from "@shepherdjerred/bugsink-config/cli";
import { describeFailure } from "#cli/describe-failure.ts";

export function reportFleetFatal(error: unknown, operation: string): void {
  reportCliError(error, {
    service: "pr-fleet-controller",
    component: "cli",
    operation,
  });
}

export async function runFleetCli(main: () => Promise<void>): Promise<void> {
  try {
    await runCliWithErrorReporting(
      {
        service: "pr-fleet-controller",
        component: "cli",
        operation: "run",
      },
      main,
    );
  } catch (error) {
    process.stderr.write(`${describeFailure(error)}\n`);
    process.exitCode = 1;
  }
}
