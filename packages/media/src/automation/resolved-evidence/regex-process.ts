import { z } from "zod";
import path from "node:path";
import { fileURLToPath } from "node:url";
import protocol from "./regex-protocol.schema.json" with { type: "json" };
import { RegexObservationsSchema } from "./regex-evidence.ts";
import { readRegexSchema } from "./regex-schema.ts";

const RESOLVED_NATIVE_BIN = fileURLToPath(
  new URL("../../../generated/native-tools/bin", import.meta.url),
);
const GENERATED_NATIVE_BIN = RESOLVED_NATIVE_BIN.startsWith("/$bunfs/")
  ? "/app/packages/media/generated/native-tools/bin"
  : RESOLVED_NATIVE_BIN;

const requestValidator = z.fromJSONSchema(
  readRegexSchema(protocol.$defs.request),
);

const regexTimeoutCounters = {
  unknownObservations: 0,
  unknownRuns: 0,
  processTimeouts: 0,
};

/** Production passes a published executable; operator tooling may supply dotnet run. */
export async function runRegexMatcher(
  command: readonly string[],
  requests: unknown,
  options?: { processTimeoutMs?: number },
) {
  const validated = requestValidator.parse({ protocolVersion: 1, requests });
  const input = JSON.stringify(validated);
  if (input.length > protocol["x-execution"].maxInputCharacters)
    throw new Error("Regex input exceeds protocol limit");
  if (command.length === 0) throw new Error("Regex executable is required");
  const executable = command[0];
  if (executable === undefined) throw new Error("Regex executable is required");
  const requestCount = Array.isArray(requests) ? requests.length : 0;
  const processTimeoutMs =
    options?.processTimeoutMs ??
    protocol["x-execution"].processTimeoutMilliseconds;
  const output = await execute({
    executable,
    args: command.slice(1),
    input,
    requestCount,
    processTimeoutMs,
  });
  const result = RegexObservationsSchema.parse(JSON.parse(output));
  if (result.culture !== "en-US") throw new Error("Regex culture mismatch");
  const unknownCount = result.observations.filter(
    (item) => item.result === "unknown",
  ).length;
  if (unknownCount > 0) {
    regexTimeoutCounters.unknownObservations += unknownCount;
    regexTimeoutCounters.unknownRuns += 1;
    // Never log patterns or input values: they may contain private release metadata.
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "media.regex_oracle.match_unknown",
        unknownCount,
        requestCount: result.observations.length,
        matchTimeoutMs: protocol["x-execution"].matchTimeoutMilliseconds,
        matchAttempts: protocol["x-execution"].matchAttempts,
        totalUnknownObservations: regexTimeoutCounters.unknownObservations,
        totalUnknownRuns: regexTimeoutCounters.unknownRuns,
      }),
    );
  }
  return result;
}

async function execute(params: {
  executable: string;
  args: readonly string[];
  input: string;
  requestCount: number;
  processTimeoutMs: number;
}): Promise<string> {
  const { executable, args, input, requestCount, processTimeoutMs } = params;
  const inheritedPath = process.env["PATH"];
  const searchPath =
    inheritedPath === undefined || inheritedPath === ""
      ? GENERATED_NATIVE_BIN
      : `${GENERATED_NATIVE_BIN}${path.delimiter}${inheritedPath}`;
  let child: Bun.Subprocess<"pipe", "pipe", "pipe">;
  try {
    child = Bun.spawn([executable, ...args], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        PATH: searchPath,
        ...(process.platform === "win32"
          ? {
              ...(process.env["SystemRoot"] === undefined
                ? {}
                : { SystemRoot: process.env["SystemRoot"] }),
              ...(process.env["ComSpec"] === undefined
                ? {}
                : { ComSpec: process.env["ComSpec"] }),
            }
          : {}),
        DOTNET_NOLOGO: "1",
        LANG: "en_US.UTF-8",
      },
      windowsHide: true,
    });
  } catch {
    throw new Error("Regex executable could not start");
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let stderrBytes = 0;
  const state: { failure: Error | null } = { failure: null };
  const stop = (message: string) => {
    state.failure ??= new Error(message);
    child.kill("SIGKILL");
  };
  const timeout = setTimeout(() => {
    regexTimeoutCounters.processTimeouts += 1;
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "media.regex_oracle.process_timeout",
        requestCount,
        processTimeoutMs,
        totalProcessTimeouts: regexTimeoutCounters.processTimeouts,
      }),
    );
    stop("Regex matcher timed out");
  }, processTimeoutMs);

  const readStdout = async () => {
    const maxOutputBytes =
      protocol["x-execution"].maxInputCharacters * 6 + 1_000_000;
    for await (const chunk of child.stdout) {
      bytes += chunk.byteLength;
      if (bytes > maxOutputBytes) {
        stop("Regex output exceeds protocol limit");
        break;
      }
      chunks.push(chunk);
    }
  };
  // Never log raw subprocess errors: they may contain a private release or regex input.
  const readStderr = async () => {
    for await (const chunk of child.stderr) {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > 16_384) {
        stop("Regex diagnostic output exceeds limit");
        break;
      }
    }
  };
  const writeStdin = async () => {
    try {
      void child.stdin.write(input);
      await child.stdin.end();
    } catch {
      state.failure ??= new Error("Regex input pipe failed");
    }
  };

  try {
    const results = await Promise.all([
      writeStdin(),
      readStdout(),
      readStderr(),
      child.exited,
    ]);
    const code = results[3];
    if (state.failure !== null) throw state.failure;
    if (code === 0 && child.signalCode === null) {
      return Buffer.concat(chunks).toString("utf8");
    }
    throw new Error(
      `Regex matcher failed with exit code ${String(child.signalCode === null ? code : null)}`,
    );
  } finally {
    clearTimeout(timeout);
  }
}
