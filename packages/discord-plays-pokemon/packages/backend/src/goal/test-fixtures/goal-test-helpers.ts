import path from "node:path";
import type { Config } from "#src/config/schema.ts";

export async function createGoalRuntimeDirectory(
  prefix = "pokemon-goal",
): Promise<string> {
  const directory = path.join(
    Bun.env["TMPDIR"] ?? "/tmp",
    `${prefix}-${crypto.randomUUID()}`,
  );
  await Bun.write(path.join(directory, ".keep"), "", { createPath: true });
  return directory;
}

export function makeGoalTestConfig(
  runtimeDirectory: string,
  overrides: Partial<Config["game"]["goal"]> = {},
): Config["game"]["goal"] {
  return {
    enabled: true,
    model: "gpt-5.6-sol",
    reasoning_effort: "medium",
    runtime_directory: runtimeDirectory,
    screenshot_dir: "screenshots",
    state_path: "goal-state.json",
    memory_dir: "goal-memory",
    control_host: "127.0.0.1",
    control_port: 8082,
    max_runtime_minutes: 30,
    lock_minutes: 5,
    progress_update_interval_seconds: 60,
    // Long real-clock floor so the interval timer never fires in tests that
    // don't exercise it; interval tests override with a sub-second value.
    update_interval_seconds: 600,
    command_limits: {
      max_quantity_per_action: 60,
      chord_max_commands: 32,
      chord_max_total: 200,
    },
    ...overrides,
  };
}

export async function waitForCondition(
  poll: () => boolean,
  timeoutMs: number,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (poll()) return;
    await Bun.sleep(10);
  }
  throw new Error("waitForCondition timeout");
}
