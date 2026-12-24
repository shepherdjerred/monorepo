import { z } from "zod";

/** The minecraft-tsmc StatefulSet's desired and ready replica counts. */
export const StatefulSetReplicas = z.object({
  spec: z.object({ replicas: z.number().int().nonnegative() }),
  status: z
    .object({ readyReplicas: z.number().int().nonnegative().optional() })
    .optional(),
});

export type CommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export type Command = (
  args: readonly string[],
  input?: string,
) => Promise<CommandResult>;

export async function stormServerReady(command: Command): Promise<boolean> {
  const server = StatefulSetReplicas.parse(
    JSON.parse(
      await run(command, [
        "--request-timeout=15s",
        "-n",
        "minecraft-tsmc",
        "get",
        "statefulset",
        "minecraft-tsmc",
        "-o",
        "json",
      ]),
    ),
  );
  return server.spec.replicas > 0 && (server.status?.readyReplicas ?? 0) > 0;
}

/** ANSI SGR sequences rcon-cli appends to console output (e.g. trailing reset). */
const ANSI_SGR = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;]*m`, "gu");
const CONTROL_CHARS = /\p{Cc}/gu;

/**
 * Bounded, whitespace-collapsed excerpt of an RCON response for mismatch
 * diagnostics (strips ANSI SGR and control bytes, caps at `maxLength`).
 */
export function formatStormRconExcerpt(
  response: string,
  maxLength = 200,
): string {
  const cleaned = response
    .replaceAll(ANSI_SGR, "")
    .replaceAll(CONTROL_CHARS, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (cleaned.length === 0) {
    return "(empty)";
  }
  return cleaned.length <= maxLength
    ? cleaned
    : `${cleaned.slice(0, Math.max(0, maxLength - 3))}...`;
}

export async function stormRcon(
  command: Command,
  instruction: string,
): Promise<string> {
  const output = await run(command, [
    "--request-timeout=15s",
    "-n",
    "minecraft-tsmc",
    "exec",
    "minecraft-tsmc-0",
    "-c",
    "minecraft-tsmc",
    "--",
    "rcon-cli",
    instruction,
  ]);
  return output.replaceAll(ANSI_SGR, "");
}

export async function kubectl(
  args: readonly string[],
  input?: string,
): Promise<CommandResult> {
  return await spawnKubectl(args, input, {});
}

/**
 * `kubectl` killed after `timeoutMs`, reported as a nonzero exit.
 * `--request-timeout` does not bound an `exec` whose stream never opens.
 */
export function boundedKubectl(timeoutMs: number, binary?: string): Command {
  return async (args, input) =>
    await spawnKubectl(args, input, { timeoutMs, binary });
}

async function spawnKubectl(
  args: readonly string[],
  input: string | undefined,
  options: { timeoutMs?: number; binary?: string | undefined },
): Promise<CommandResult> {
  const process = Bun.spawn([options.binary ?? "kubectl", ...args], {
    ...(options.timeoutMs === undefined
      ? {}
      : { timeout: options.timeoutMs, killSignal: "SIGKILL" }),
    stdin: input === undefined ? "ignore" : "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: Bun.env,
    windowsHide: true,
  });
  if (input !== undefined) {
    if (process.stdin === undefined) {
      throw new Error("kubectl stdin pipe was not created");
    }
    await process.stdin.write(input);
    await process.stdin.end();
  }
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  return { stdout, stderr, exitCode };
}

export function commandFailure(
  args: readonly string[],
  result: CommandResult,
): Error {
  // Keep API errors but never log command input, which can include manifest
  // or deployment environment values.
  return new Error(
    `kubectl ${args.join(" ")} failed (${String(result.exitCode)}): ${result.stderr.trim()}`,
  );
}

export async function run(
  command: Command,
  args: readonly string[],
  input?: string,
): Promise<string> {
  const result = await command(args, input);
  if (result.exitCode !== 0) {
    throw commandFailure(args, result);
  }
  return result.stdout;
}
