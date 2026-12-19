#!/usr/bin/env bun
//
// Build a Release bundle, launch it, and require that it stays up.
//
// ## Why this exists
//
// A Release build shipped that could not start. `ENABLE_HARDENED_RUNTIME: YES`
// plus ad-hoc signing makes dyld's library validation reject embedded libraries
// or frameworks that do not share the main executable's Team ID, and ad-hoc
// signing has none. Debug hid it completely, because Xcode adds
// `com.apple.security.get-task-allow` for debugging and that entitlement
// disables library validation as a side effect.
//
// So Debug launched, Release crashed, and `xcodebuild` said BUILD SUCCEEDED for
// both. A bundle that cannot start is still a bundle that built. `mac:verify`
// ended in a **Debug** `xcodebuild` and XCUITest drives the **Debug** app, so
// nothing in the repository ever ran the Release configuration at all. It was
// found by installing the app and watching it fail to open.
//
// ## Why launching, rather than inspecting the signature
//
// A static check would have to reproduce library validation's rule from
// `codesign` output — a *model* of what the kernel does, which can be wrong and
// which nobody would notice was wrong. Launching is ground truth. It also
// catches a crash in `AppEnvironment.init`, a missing Info.plist key, and a
// modal thrown at startup, none of which a signature check can see.
//
// ⚠️ `codesign --verify --deep --strict` is **not** a substitute: it passed on
// the broken bundle.
//
// ## Why it does not steal focus
//
// This runs from `mac:verify` and from a git hook while someone is working.
// `open -g -j` launches in the background and hidden, and the run asserts the
// app never became frontmost — so a regression that makes the app force itself
// forward fails here rather than in the middle of someone's sentence. The same
// concern produced `OffscreenSnapshot`'s `.prohibited` activation policy; that
// technique is not available here because this is the real app, so the flags
// plus the assertion stand in for it.
//
// ## Why a pre-existing copy does not fail the run
//
// The script used to refuse to launch when any copy of the Release bundle was
// already running, so a previous run could never be mistaken for this one.
// That refusal was correct attribution but a self-perpetuating wedge: build
// 17476 was canceled between `open` and the SIGTERM cleanup, the orphaned app
// survived (cancellation signals reach the job's processes, but the launched
// app was adopted by launchd and lives outside them), and every later build
// failed the pre-check without testing anything. Nothing reaps the orphan;
// the CI host persists across builds.
//
// So the run snapshots the pids it finds at startup and asserts only on pids
// that appear afterwards. A stale copy is host state, not evidence about this
// build's bundle, and ignoring it cannot bless a broken build: the survival,
// focus, and clean-shutdown assertions still run against exactly the copy this
// run launched. The script only ever signals those pids; a pre-existing copy
// is left alone, including a wedged one left running for inspection by an
// earlier run. UID, exact argv, process start time and the mapped executable
// are checked before signaling, so a reused PID cannot inherit ownership.
//
// ## Why cancellation reaps the launched copy
//
// Ordinary failures and SIGTERM/SIGINT use the same bounded owned cleanup.
// A shutdown timeout deliberately retains the process for inspection.

import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  OwnedSmokeProcesses,
  SmokeLaunchGate,
  executableMappingMatches,
  inspectExecutableMapping,
  parseProcessTable,
  withSmokeCleanup,
  type SmokeProcess,
} from "./smoke-processes.ts";
import {
  inspectAquaGuiSession,
  requireAquaGuiSession,
} from "./smoke-session.ts";
import { fail, writeLine } from "./script-io.ts";

const packageRoot = path.resolve(import.meta.dir, "..");
const appPath = path.join(
  packageRoot,
  ".build/xcode/Build/Products/Release/TaskNotes.app",
);
const crashReports = path.join(homedir(), "Library/Logs/DiagnosticReports");
const smokeRunID = randomUUID();
const evidenceDirectory = path.join(
  packageRoot,
  ".build/release-smoke",
  smokeRunID,
);
const receiptPath = path.join(evidenceDirectory, "startup.txt");
const stateDirectory = path.join(
  homedir(),
  "Library/Containers/red.sjer.tasknotes.mac/Data/Library/Application Support/FacetReleaseSmoke",
  smokeRunID,
);

/** A live PID and successful engine/account startup must belong to this UUID. */
export function requireStartupMarker(
  runID: string,
  pid: number,
  contents: string,
): void {
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    contents !== `${runID} ${String(pid)}\n`
  ) {
    throw new Error("Release startup marker does not belong to this run/PID");
  }
}

/** How long the app must survive. Two probes, so a slow crash is still caught. */
const earlyProbeMs = 3000;
const lateProbeMs = 8000;

async function run(command: readonly string[]): Promise<string> {
  const child = Bun.spawn([...command], {
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
    windowsHide: true,
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (status !== 0) {
    fail(
      `${command.join(" ")} exited ${status.toString()}\n${stdout}\n${stderr}`,
    );
  }
  return stdout;
}

/** Every crash report currently on disk, so a new one can be attributed. */
async function crashReportNames(): Promise<ReadonlySet<string>> {
  try {
    return new Set(await readdir(crashReports));
  } catch {
    // No directory means no crashes have ever been written. An empty set is the
    // correct answer, not an error — this is the only place in the script where
    // a missing thing is benign.
    return new Set();
  }
}

async function processSnapshot(): Promise<readonly SmokeProcess[]> {
  const child = Bun.spawn(
    ["/bin/ps", "-ww", "-axo", "pid=,uid=,lstart=,comm="],
    {
      stdout: "pipe",
      stderr: "ignore",
      env: { ...Bun.env, LC_ALL: "C" },
      timeout: 1000,
      windowsHide: true,
    },
  );
  const [stdout, status] = await Promise.all([
    new Response(child.stdout).text(),
    child.exited,
  ]);
  if (status !== 0)
    throw new Error("Cannot inspect Release smoke process identities");
  const executable = path.join(appPath, "Contents/MacOS/TaskNotes");
  const candidates = parseProcessTable(stdout).filter(
    (record) =>
      record.command === executable && record.uid === process.getuid?.(),
  );
  const snapshots = await Promise.all(
    candidates.map(async (record) => {
      const target = Bun.spawn(
        [
          "/bin/ps",
          "-ww",
          "-p",
          record.pid.toString(),
          "-o",
          "pid=,uid=,lstart=,command=",
        ],
        {
          stdout: "pipe",
          stderr: "ignore",
          env: { ...Bun.env, LC_ALL: "C" },
          timeout: 1000,
          windowsHide: true,
        },
      );
      const [argv, exit] = await Promise.all([
        new Response(target.stdout).text(),
        target.exited,
      ]);
      if (exit === 1) return [];
      if (exit !== 0)
        throw new Error("Cannot inspect Release smoke process argv");
      return parseProcessTable(argv).filter(
        (current) =>
          current.pid === record.pid &&
          current.uid === record.uid &&
          current.startedAt === record.startedAt,
      );
    }),
  );
  return snapshots.flat();
}

async function mappedExecutableMatches(pid: number): Promise<boolean> {
  const inspection = await inspectExecutableMapping(
    pid,
    path.join(appPath, "Contents/MacOS/TaskNotes"),
  );
  // Only closed metadata is logged, never lsof output or unrelated processes.
  writeLine(
    `verify-launch: executable inspection ${JSON.stringify(inspection)}`,
  );
  return executableMappingMatches(inspection);
}

async function ownedPids(owned: OwnedSmokeProcesses): Promise<number[]> {
  const records = await owned.current();
  return records.map((record) => record.pid);
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((done) => {
    setTimeout(done, ms);
  });
}

/** The bundle identifier macOS currently considers frontmost. */
async function frontmostBundleId(): Promise<string> {
  const child = Bun.spawn(["lsappinfo", "front"], {
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const frontText = await new Response(child.stdout).text();
  const asn = frontText.trim();
  await child.exited;
  if (asn.length === 0) return "";
  const info = Bun.spawn(["lsappinfo", "info", "-only", "bundleid", asn], {
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const line = await new Response(info.stdout).text();
  await info.exited;
  // `"CFBundleIdentifier"="com.apple.Terminal"` — take the second quoted field.
  return line.split('"')[3] ?? "";
}

/**
 * SIGTERM/SIGINT arrive here on job cancellation or Ctrl-C: reap exactly the
 * copies this run launched, then exit with the conventional 128+signo status.
 * Installed before `open` so the launch-to-cleanup window is covered. A signal
 * that arrives before the launch simply finds nothing of ours to reap.
 */
async function main(
  owned: OwnedSmokeProcesses,
  launch: () => Promise<void>,
): Promise<void> {
  // The app computes this private path independently from the UUID. No launch
  // path override, normal profile read, or production Keychain service is used.
  try {
    await lstat(stateDirectory);
    fail(`refusing an existing Release smoke run directory: ${stateDirectory}`);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  const beforeCrashes = await crashReportNames();
  const frontBefore = await frontmostBundleId();
  await mkdir(path.join(packageRoot, ".build/release-smoke"), {
    recursive: true,
  });
  await mkdir(evidenceDirectory, { mode: 0o700 });

  writeLine(`verify-launch: launching ${appPath} in the background`);
  // `-g` does not bring it to the foreground, `-j` launches it hidden, `-n`
  // opens a new instance rather than activating an existing one.
  await launch();

  await sleep(earlyProbeMs);
  let pids = await ownedPids(owned);
  if (pids.length === 0) {
    const after = await crashReportNames();
    const created = [...after].filter(
      (name) => !beforeCrashes.has(name) && name.startsWith("TaskNotes"),
    );
    if (created.length > 0) {
      const report = path.join(crashReports, created[0] ?? "");
      const text = await Bun.file(report).text();
      // The interesting line is the termination reason — for the bug this script
      // exists to catch it names the code signature rather than a Swift frame.
      const reason =
        /"termination":\{[^}]*\}/.exec(text)?.[0] ??
        /Library not loaded[^"]{0,200}/.exec(text)?.[0] ??
        "no termination detail found";
      fail(
        `the app crashed within ${String(earlyProbeMs / 1000)}s.\n  ${report}\n  ${reason}`,
      );
    }
    fail(
      `the app was not running ${String(earlyProbeMs / 1000)}s after launch, and wrote no crash ` +
        "report. It may have exited cleanly, which a GUI app should not do.",
    );
  }

  if (pids.length !== 1)
    fail("expected exactly one owned Release smoke process");
  const pid = pids[0];
  if (pid === undefined) fail("missing owned Release smoke process");
  const markerPath = path.join(stateDirectory, `started.${pid.toString()}`);
  const receipt = Bun.file(receiptPath);
  if (!(await receipt.exists()) || receipt.size === 0)
    fail(`startup did not complete: missing receipt for ${markerPath}`);
  requireStartupMarker(smokeRunID, pid, await receipt.text());
  await Bun.write(
    path.join(evidenceDirectory, "provenance.json"),
    `${JSON.stringify(
      {
        runID: smokeRunID,
        processID: pid,
        appPath,
        stateDirectory,
        markerPath,
        receiptPath,
        executableSHA256: new Bun.CryptoHasher("sha256")
          .update(
            await Bun.file(`${appPath}/Contents/MacOS/TaskNotes`).arrayBuffer(),
          )
          .digest("hex"),
        liveSyncAcceptance: false,
      },
      null,
      2,
    )}\n`,
  );

  await sleep(lateProbeMs - earlyProbeMs);
  pids = await ownedPids(owned);
  if (pids.length === 0) {
    fail(
      `the app died between ${String(earlyProbeMs / 1000)}s and ${String(lateProbeMs / 1000)}s`,
    );
  }
  if (pids.length !== 1 || pids[0] !== pid)
    fail("the owned Release smoke process changed");

  const frontAfter = await frontmostBundleId();
  if (frontAfter !== frontBefore) {
    // Not fatal to correctness, but this script runs while someone is typing.
    fail(
      `launching the app changed the frontmost application from "${frontBefore}" to ` +
        `"${frontAfter}". It was launched with -g -j and must not activate itself.`,
    );
  }

  await owned.shutdown();
  writeLine(
    `verify-launch: Release bundle launched, survived ${String(lateProbeMs / 1000)}s, ` +
      `completed isolated startup (${smokeRunID}), never took focus, and exited on SIGTERM`,
  );
}

async function execute(): Promise<void> {
  await requireAquaGuiSession();
  const uid = process.getuid?.();
  if (uid === undefined)
    throw new Error("Release smoke requires a current POSIX UID");
  const initial = await processSnapshot();
  const baseline = new Set(initial.map((record) => record.pid));
  const owned = new OwnedSmokeProcesses(
    {
      snapshot: processSnapshot,
      executableMatches: mappedExecutableMatches,
      signal(pid) {
        try {
          process.kill(pid, "SIGTERM");
        } catch (error) {
          if (!(
            error instanceof Error &&
            "code" in error &&
            error.code === "ESRCH"
          ))
            throw error;
        }
      },
      now: Date.now,
      sleep,
    },
    `${path.join(appPath, "Contents/MacOS/TaskNotes")} --facet-release-smoke ${smokeRunID}`,
    uid,
    baseline,
  );
  const launch = new SmokeLaunchGate(
    () =>
      run([
        "open",
        "-g",
        "-j",
        "-n",
        "--stdout",
        receiptPath,
        appPath,
        "--args",
        "--facet-release-smoke",
        smokeRunID,
      ]),
    () => sleep(earlyProbeMs),
  );
  const cleanup = async (): Promise<void> => {
    await launch.settle();
    await owned.shutdown();
  };
  let cancelling = false;
  const cancel = async (signal: "SIGTERM" | "SIGINT"): Promise<void> => {
    if (cancelling) return;
    cancelling = true;
    launch.cancel();
    try {
      await cleanup();
    } catch (error) {
      reportFailure(error);
    }
    process.exit(signal === "SIGTERM" ? 143 : 130);
  };
  const terminate = (): void => {
    void cancel("SIGTERM");
  };
  const interrupt = (): void => {
    void cancel("SIGINT");
  };
  process.on("SIGTERM", terminate);
  process.on("SIGINT", interrupt);
  try {
    await withSmokeCleanup(() => main(owned, () => launch.launch()), cleanup);
  } finally {
    process.off("SIGTERM", terminate);
    process.off("SIGINT", interrupt);
  }
}

function reportFailure(error: unknown): void {
  console.error(
    `verify-launch: ${error instanceof Error ? error.message : "unexpected failure"}`,
  );
  if (error instanceof AggregateError)
    for (const cause of error.errors) reportFailure(cause);
}

if (import.meta.main) {
  if (Bun.argv.includes("--skip-if-no-gui")) {
    const session = await inspectAquaGuiSession();
    if (!session.available) {
      console.error(`mac-bundle-verify: skipping (${session.reason})`);
      process.exit(0);
    }
    process.exit(1);
  }
  try {
    await execute();
  } catch (error) {
    reportFailure(error);
    process.exitCode = 1;
  }
}
