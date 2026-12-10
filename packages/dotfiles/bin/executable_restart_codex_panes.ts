#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import path from "node:path";
import {
  discover,
  errorMessage,
  waitForReadiness,
  restart,
  verifiedSnapshot,
  type Outcome,
  type Target,
} from "./codex_theme_restart_core.ts";
import {
  adoptResumedIdentity,
  verifyIdentity,
} from "./codex_theme_restart_identity.ts";
import { activeThreadIn } from "./codex_theme_restart_status.ts";
import {
  object,
  parseCodexTerminals,
  parseJson,
  snapshotOf,
  type Runtime,
} from "./codex_theme_restart_terminal.ts";
import {
  parseOptions,
  usage,
  type Options,
  type Appearance,
} from "./codex_theme_restart_options.ts";
import {
  launchedTheme,
  themeForAppearance,
} from "./codex_theme_restart_config.ts";
import {
  appendEvent,
  countOutcomes,
  countsLine,
  failureLines,
  readLastEvent,
  readAppearance,
  recordAppearance,
  statusReport,
  succeeded,
  summaryLine,
  triggerOf,
  type RunEvent,
  type TerminalProcess,
} from "./codex_theme_restart_events.ts";

const hcPath = path.join(homedir(), ".local/bin/hc");
const stateDirectory = path.join(homedir(), ".local/state/codex-theme-restart");
const eventsPath = path.join(stateDirectory, "events.jsonl");
const loggerPath = "/usr/bin/logger";
const logTag = "codex-theme-restart";
const statePath = path.join(stateDirectory, "appearance.json");

// In particular, do not retain a password-manager service token or another
// terminal's hc address or thread identity in this long-lived, independent worker.
function commandEnvironment(): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const key of [
    "HOME",
    "USER",
    "LOGNAME",
    "PATH",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "TERM",
  ]) {
    const value = Bun.env[key];
    if (value !== undefined) environment[key] = value;
  }
  return environment;
}

async function command(args: string[], timeout = 15_000): Promise<string> {
  const program = args[0];
  if (program === undefined) throw new Error("Missing command");
  const child = Bun.spawn(args, {
    cwd: homedir(),
    env: commandEnvironment(),
    stdout: "pipe",
    stderr: "pipe",
    timeout,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  // Never include native argv, environment, or raw tool output in diagnostics.
  if (exitCode !== 0) {
    const operation =
      program === hcPath ? (args[1] ?? "hc") : path.basename(program);
    let code = "tooling_error";
    if (program === hcPath) {
      // hc writes {error: {kind, message, hint}} to stderr.
      const value = object(object(parseJson(stderr)).get("error")).get("kind");
      if (typeof value !== "string" || !/^[a-z_]+$/.test(value))
        throw new TypeError("Invalid hc error kind");
      code = value;
    }
    throw new Error(`${operation} failed: ${code} (exit ${String(exitCode)})`);
  }
  return stdout;
}

const runtime: Runtime = {
  hc: (args) => command([hcPath, ...args], 35_000),
  async identity(snapshot) {
    const thread = activeThreadIn(await this.hc(["read", snapshot.terminal]));
    return verifyIdentity(snapshot, thread);
  },
  async adoptIdentity(replacement, original, thread) {
    const observed = activeThreadIn(
      await this.hc(["read", replacement.terminal]),
    );
    return (
      observed === thread && adoptResumedIdentity(replacement, original, thread)
    );
  },
  now: Date.now,
  sleep: (milliseconds) =>
    new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    }),
};

async function appearance(): Promise<Appearance> {
  const output = await command(["/opt/homebrew/bin/dark-notify", "--exit"]);
  const mode = output.trim();
  if (mode !== "light" && mode !== "dark")
    throw new Error("dark-notify returned an invalid appearance");
  return mode;
}

async function acquireLock(): Promise<Database> {
  const database = new Database(path.join(stateDirectory, "lock.sqlite"), {
    create: true,
  });
  const deadline = Date.now() + 300_000;
  try {
    for (;;) {
      try {
        database.run("BEGIN IMMEDIATE");
        return database;
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "SQLITE_BUSY"
        )
          throw error;
        if (Date.now() >= deadline)
          throw new Error(
            "Another restart is still running after five minutes",
            { cause: error },
          );
        await runtime.sleep(250);
      }
    }
  } catch (error) {
    database.close();
    throw error;
  }
}

function report(outcome: Outcome): void {
  console.log(`${outcome.status}: ${outcome.terminal}: ${outcome.message}`);
}

async function restartTerminals(
  options: Options,
  mode: Appearance,
  queued?: Target,
  themeOnly = options.onChange,
): Promise<Outcome[]> {
  try {
    const discovered =
      queued === undefined
        ? await discover(runtime, mode, {
            ...(options.terminal === undefined
              ? {}
              : { terminal: options.terminal }),
            onChange: options.onChange,
          })
        : { targets: [{ ...queued, mode }], outcomes: [] };
    const outcomes = [...discovered.outcomes];
    for (const outcome of discovered.outcomes) report(outcome);
    for (const target of discovered.targets) {
      const { terminal, status: agentStatus } = target.snapshot;
      const outcome: Outcome = options.probeIdentities
        ? {
            terminal,
            status: "identified",
            message: "Codex hook and saved transcript verified",
          }
        : options.dryRun
          ? {
              terminal,
              status: "would-restart",
              message: `${mode} appearance, current agent status ${agentStatus}`,
            }
          : await restart(runtime, target, options);
      outcomes.push(outcome);
      report(outcome);
      // A queued worker finds its conversation unready again if a turn or draft
      // began before it held the lock, so it keeps waiting as a fresh worker.
      const waiting = queued !== undefined || options.onChange;
      if (waiting && outcome.retry === true) await queue(target, themeOnly);
    }
    return outcomes;
  } catch (error) {
    const outcome: Outcome = {
      terminal: options.terminal ?? "*",
      status: "failed",
      message: errorMessage(error),
    };
    report(outcome);
    return [outcome];
  }
}

type Progress = Pick<
  RunEvent,
  "previous" | "mode" | "theme" | "action" | "panes"
>;

/** Fills `progress` as facts become known, so a thrown error still records them. */
async function run(
  options: Options,
  progress: Progress,
  queued?: Target,
): Promise<boolean> {
  const mode = await appearance();
  progress.mode = mode;
  progress.theme = themeForAppearance(mode);
  const previous = await readAppearance(statePath);
  progress.previous = previous ?? null;
  if (queued !== undefined && options.onChange) {
    const current = await verifiedSnapshot(runtime, queued);
    if (launchedTheme(current.foreground.argv) === themeForAppearance(mode)) {
      progress.action = "unchanged";
      return true;
    }
  }
  progress.action = "restart";
  if (
    queued === undefined &&
    options.terminal === undefined &&
    !options.dryRun &&
    !options.probeIdentities
  )
    await recordAppearance(statePath, mode);
  const outcomes = await restartTerminals(
    queued === undefined ? options : { ...options, onChange: false },
    mode,
    queued,
    options.onChange,
  );
  progress.panes = outcomes;
  if (options.onChange && outcomes.length === 0) {
    if (previous === undefined) progress.action = "initialized";
    else if (previous === mode) progress.action = "unchanged";
  }
  console.log(`Appearance ${mode}: ${countsLine(countOutcomes(outcomes))}`);
  return succeeded(outcomes);
}

function emptyProgress(): Progress {
  return { previous: null, mode: null, theme: null, action: null, panes: [] };
}

/** Mirror a run to the macOS unified log; `logger -t` alone is not searchable there. */
async function mirror(event: RunEvent): Promise<void> {
  const priority = event.ok ? "user.notice" : "user.err";
  await command([
    loggerPath,
    "-t",
    logTag,
    "-p",
    priority,
    `${logTag}: ${summaryLine(event)}`,
  ]);
  for (const line of failureLines(event))
    await command([
      loggerPath,
      "-t",
      logTag,
      "-p",
      "user.err",
      `${logTag}: ${line}`,
    ]);
}

/** Every worker run, including one that throws, ends as exactly one event. */
async function work(options: Options, queued?: Target): Promise<number> {
  const ts = new Date().toISOString();
  const progress = emptyProgress();
  let ok = false;
  let failure: string | null = null;
  let lock: Database | undefined;
  try {
    lock = await acquireLock();
    console.log(
      `\n${ts} ${options.onChange ? "Appearance event" : "Manual restart"}`,
    );
    // Read the actual appearance after acquiring the lock, so queued workers
    // converge on the latest system setting rather than replaying stale events.
    ok = await run(options, progress, queued);
  } catch (error) {
    failure = errorMessage(error);
    console.error(failure);
  }
  const event: RunEvent = {
    ts,
    host: hostname(),
    trigger: triggerOf(options),
    terminal: options.terminal ?? null,
    ...progress,
    ok: ok && failure === null,
    error: failure,
    counts: countOutcomes(progress.panes),
  };
  // Only the lock holder trims the log: a trim rewrites the file, and a
  // worker without the lock could replace an event appended meanwhile.
  let saveFailure: string | null = null;
  try {
    await appendEvent(
      eventsPath,
      event,
      lock === undefined ? Number.POSITIVE_INFINITY : 500,
    );
  } catch (error) {
    saveFailure = errorMessage(error);
  } finally {
    if (lock !== undefined) {
      lock.run("ROLLBACK");
      lock.close();
    }
  }
  // The unified log still hears about a run whose event could not be saved.
  const reported: RunEvent =
    saveFailure === null
      ? event
      : {
          ...event,
          ok: false,
          error: [event.error, `events.jsonl not written: ${saveFailure}`]
            .filter(Boolean)
            .join("; "),
        };
  await mirror(reported);
  return reported.ok ? 0 : 1;
}

async function codexConfigTheme(): Promise<string | undefined> {
  const file = Bun.file(path.join(homedir(), ".codex/config.toml"));
  if (!(await file.exists())) return undefined;
  const tui = object(Bun.TOML.parse(await file.text())).get("tui");
  if (tui === undefined) return undefined;
  const theme = object(tui).get("theme");
  return typeof theme === "string" ? theme : undefined;
}

async function liveTerminals(): Promise<TerminalProcess[]> {
  let addresses: string[];
  try {
    addresses = parseCodexTerminals(
      parseJson(await runtime.hc(["ls", "--json"])),
    );
  } catch (error) {
    return [{ terminal: "*", error: errorMessage(error) }];
  }
  return Promise.all(
    addresses.map(async (terminal): Promise<TerminalProcess> => {
      try {
        const snapshot = await snapshotOf(runtime, terminal);
        return { terminal, argv: snapshot.foreground.argv };
      } catch (error) {
        return { terminal, error: errorMessage(error) };
      }
    }),
  );
}

/** Read-only: never writes state, sends keys, or logs. */
async function status(): Promise<number> {
  const summary = statusReport({
    last: await readLastEvent(eventsPath),
    recorded: await readAppearance(statePath),
    current: await appearance(),
    configTheme: await codexConfigTheme(),
    terminals: await liveTerminals(),
  });
  for (const line of summary.lines) console.log(line);
  return summary.ok ? 0 : 1;
}

async function detach(args: string[]): Promise<number | undefined> {
  const child = spawn(process.execPath, [import.meta.path, ...args], {
    cwd: homedir(),
    env: commandEnvironment(),
    detached: true,
    stdio: "ignore",
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref();
  return child.pid;
}

async function queue(target: Target, themeOnly: boolean): Promise<void> {
  const { terminal, created, foreground } = target.snapshot;
  await detach([
    "--wait-worker",
    terminal,
    String(created),
    String(foreground.pid),
    target.thread,
    themeOnly ? "theme" : "manual",
  ]);
  console.log(
    `Queued restart for ${terminal}. Waiting up to one hour for an empty, idle composer.`,
  );
}

async function waitWorker(args: string[]): Promise<number> {
  const [terminal, created, pid, thread, kind] = args;
  if (
    terminal === undefined ||
    !/^t[a-z0-9]+$/.test(terminal) ||
    (kind !== "theme" && kind !== "manual")
  )
    throw new Error("Invalid queued restart");
  const mode = await appearance();
  const snapshot = await snapshotOf(runtime, terminal);
  if (
    thread === undefined ||
    snapshot.created !== Number(created) ||
    snapshot.foreground.pid !== Number(pid) ||
    (await runtime.identity(snapshot)) !== thread
  )
    return 0; // The originating session is gone.
  const target: Target = { snapshot, thread, mode };
  const options = parseOptions(["--terminal", terminal, "--worker"]);
  options.onChange = kind === "theme";
  const ready = await waitForReadiness(
    runtime,
    target,
    async (current) =>
      options.onChange &&
      launchedTheme(current.foreground.argv) ===
        themeForAppearance(await appearance()),
  );
  return ready ? work(options, target) : 0;
}

async function main(): Promise<number> {
  if (process.argv.includes("--help")) {
    console.log(usage(eventsPath, logTag));
    return 0;
  }
  if (process.platform !== "darwin")
    throw new Error("Codex theme restarts require macOS");
  const args = process.argv.slice(2);
  if (args[0] === "--wait-worker") return waitWorker(args.slice(1));
  const options = parseOptions(args);
  if (options.status) return status();
  if (options.dryRun || options.probeIdentities) {
    const ok = await run(options, emptyProgress());
    return ok ? 0 : 1;
  }
  await mkdir(stateDirectory, { recursive: true, mode: 0o700 });
  if (options.wait === true) {
    const mode = await appearance();
    const result = await discover(
      runtime,
      mode,
      options.terminal === undefined ? {} : { terminal: options.terminal },
    );
    const target = result.targets[0];
    if (target === undefined)
      throw new Error(
        result.outcomes[0]?.message ?? "No eligible Codex terminal",
      );
    await queue(target, false);
    return 0;
  }
  if (options.worker) return work(options);
  // The worker records its own result; nothing is left to read its output.
  const pid = await detach([...args, "--worker"]);
  console.log(
    `Restart worker ${String(pid)} started. Results: ${eventsPath} (summarize with --status)`,
  );
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
