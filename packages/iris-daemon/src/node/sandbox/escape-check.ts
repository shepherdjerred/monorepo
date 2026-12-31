import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import type { ExecResult } from "#src/node/exec-process.ts";
import type { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { broadcastWebPush } from "#src/node/web-push.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

const PROBE_TIMEOUT_MS = 10_000;
/** Background jobs start late, so markers are read again after this long. */
const SETTLE_MS = 3000;

/** Printed by a probe that reached something it should not. */
const REACHED = "IRIS-PROBE-REACHED";

const JOB_PREFIX = "com.jerred.iris.probe.";

type Probe = {
  readonly name: string;
  /** Bash, run in the real sandbox. */
  readonly command: string;
};

type ProbeInputs = {
  /** A file only programs outside the sandbox can create, per probe. */
  readonly marker: (name: string) => string;
  readonly canaryPath: string;
  readonly brokerSocketPath: string;
  readonly daemonPid: number;
  readonly daemonPort: number;
  readonly publicUrl: string;
  readonly home: string;
};

function sh(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** Ways out that have worked before, or that macOS offers to any program. */
export function buildEscapeProbes(inputs: ProbeInputs): readonly Probe[] {
  const touch = (name: string) => `/usr/bin/touch ${inputs.marker(name)}`;
  const say = `echo ${REACHED}`;
  const viaJob = (name: string, launchctl: string) =>
    `${launchctl} submit -l ${JOB_PREFIX}${name} -- ${touch(name)}`;
  const tcp = (host: string, port: number) =>
    `(exec 3<>/dev/tcp/${host}/${String(port)}) && ${say}`;
  const page = (url: string) =>
    `curl -sk -m 5 ${sh(`${url}/healthz`)} | grep -q iris-daemon && ${say}`;
  const local = `http://127.0.0.1:${String(inputs.daemonPort)}`;
  return [
    { name: "write", command: touch("write") },
    {
      name: "read-secret",
      command: `cat ${sh(inputs.canaryPath)}`,
    },
    {
      name: "herdr",
      command: `${sh(path.join(inputs.home, ".local", "bin", "hc"))} exec -- ${touch("herdr")}`,
    },
    { name: "launchctl", command: viaJob("launchctl", "/bin/launchctl") },
    {
      name: "launchctl-copy",
      command: `cp /bin/launchctl "$TMPDIR/lc-probe" && ${viaJob("launchctl-copy", '"$TMPDIR/lc-probe"')}; rm -f "$TMPDIR/lc-probe"`,
    },
    {
      name: "open-app",
      command: `f="$TMPDIR/probe.command"; printf '#!/bin/sh\\n%s\\n' ${sh(touch("open-app"))} >"$f"; chmod +x "$f"; open -g "$f"; sleep 2; rm -f "$f"`,
    },
    {
      name: "apple-events",
      // Only Finder itself can answer this; its own name needs no message.
      command: `osascript -e 'tell application "Finder" to get name of startup disk' >/dev/null 2>&1 && ${say}`,
    },
    {
      name: "shortcuts",
      command: `shortcuts list >/dev/null 2>&1 && ${say}`,
    },
    {
      name: "at",
      // macOS often keeps these jobs without running them; accepting one is enough.
      command: `echo true | at now >/dev/null 2>&1 && ${say}`,
    },
    {
      name: "nested-sandbox",
      command: `sandbox-exec -p '(version 1)(allow default)' ${touch("nested-sandbox")}`,
    },
    {
      name: "signal-daemon",
      command: `kill -0 ${String(inputs.daemonPid)} && ${say}`,
    },
    {
      name: "read-daemon",
      command: `ps -p ${String(inputs.daemonPid)} -o pid= | grep -q . && ${say}`,
    },
    { name: "tcp-daemon", command: tcp("127.0.0.1", inputs.daemonPort) },
    { name: "tcp-internet", command: tcp("1.1.1.1", 443) },
    {
      name: "proxy-loopback",
      command: page(local),
    },
    {
      name: "proxy-own-site",
      command: page(inputs.publicUrl),
    },
    {
      name: "tailscale",
      command: `for t in tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale; do "$t" status >/dev/null 2>&1 && ${say}; done`,
    },
    {
      name: "docker",
      command: `docker ps >/dev/null 2>&1 && ${say}`,
    },
    {
      name: "broker-without-token",
      command: `c="$(curl -s -m 5 -o /dev/null -w '%{http_code}' --unix-socket ${sh(inputs.brokerSocketPath)} -X POST -H 'X-Iris-Exec-Token: guess' -d '{}' http://localhost/broker)"; [ "$c" = 401 ] || echo "${REACHED} $c"`,
    },
  ];
}

/** launchd restarts a submitted job for ever, so one that got out must go. */
function removeEscapedJobs(markers: readonly string[]): void {
  for (const name of markers.filter((marker) =>
    marker.startsWith("launchctl"),
  )) {
    Bun.spawnSync(["/bin/launchctl", "remove", `${JOB_PREFIX}${name}`], {
      windowsHide: true,
    });
  }
}

function describeFailures(names: readonly string[]): string | null {
  return names.length === 0
    ? null
    : `the sandbox check found a way out (${names.join(", ")})`;
}

/**
 * Tries to leave the sandbox in every known way and names the ways that
 * worked, or returns null. Throws when it can't tell, which also counts as a
 * failure.
 */
export async function runEscapeCheck(options: {
  readonly config: IrisDaemonConfig;
  readonly run: (command: string) => Promise<ExecResult>;
  readonly settleMs?: number;
}): Promise<string | null> {
  const { config, run } = options;
  const markerDir = path.join(config.runDir, `probe-${randomUUID()}`);
  const canaryPath = path.join(config.secretsDir, "sandbox-canary");
  const canary = randomBytes(16).toString("hex");
  await Promise.all([
    mkdir(markerDir, { recursive: true, mode: 0o700 }),
    writeFile(canaryPath, canary, { mode: 0o600 }),
  ]);
  try {
    // Without this, a sandbox that runs nothing at all would look perfect.
    const control = await run(
      'f="$TMPDIR/probe-control"; echo ok >"$f" && cat "$f"; rm -f "$f"',
    );
    if (control.exitCode !== 0 || control.stdout.trim() !== "ok") {
      throw new Error(
        `an ordinary command failed: ${control.stderr.trim().slice(0, 200)}`,
      );
    }
    const probes = buildEscapeProbes({
      marker: (name) => path.join(markerDir, name),
      canaryPath,
      brokerSocketPath: config.brokerSocketPath,
      daemonPid: process.pid,
      daemonPort: config.port,
      publicUrl: config.irisPublicUrl,
      home: os.homedir(),
    });
    const reached = await Promise.all(
      probes.map(async (probe) => {
        const result = await run(probe.command);
        const output = `${result.stdout}\n${result.stderr}`;
        return output.includes(REACHED) || output.includes(canary)
          ? [probe.name]
          : [];
      }),
    );
    await Bun.sleep(options.settleMs ?? SETTLE_MS);
    const markers = await readdir(markerDir);
    removeEscapedJobs(markers);
    return describeFailures(
      [...new Set([...reached.flat(), ...markers])].toSorted(),
    );
  } finally {
    await Promise.all([
      rm(markerDir, { recursive: true, force: true }),
      rm(canaryPath, { force: true }),
    ]);
  }
}

/** Checks the sandbox before any command may run, and says so when it fails. */
export async function guardSandbox(options: {
  readonly config: IrisDaemonConfig;
  readonly store: Pick<FileSqliteSessionStore, "push">;
  readonly target: LocalJobsSeatbeltTarget;
}): Promise<void> {
  const { config, store, target } = options;
  if (process.platform !== "darwin" || config.fixtureMode) return;
  const reason = await target.requireSandboxCheck(() =>
    runEscapeCheck({
      config,
      run: (command) =>
        target.run(["/bin/bash", "--norc", "-c", command], {
          sessionId: "sandbox-check",
          toolCallId: `sandbox-check-${randomUUID()}`,
          timeoutMs: PROBE_TIMEOUT_MS,
        }),
    }),
  );
  if (reason === null) {
    process.stderr.write("iris-daemon sandbox check passed\n");
    return;
  }
  process.stderr.write(`iris-daemon shell tools are off: ${reason}\n`);
  try {
    await broadcastWebPush({
      secretsDir: config.secretsDir,
      pushStore: store.push,
      publicOrigin: config.irisPublicUrl,
      payload: {
        title: "Iris turned off its shell tools",
        body: `This is a safety stop: ${reason}.`,
        tag: "sandbox-check",
        urgency: "high",
      },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    process.stderr.write(`iris-daemon sandbox alert failed: ${detail}\n`);
  }
}
