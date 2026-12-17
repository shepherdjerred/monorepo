/**
 * Read-only workload acceptance for the promotion worker's sandbox boundary.
 *
 * Inspects the running promotion pod with `kubectl exec` and emits a JSON
 * receipt: the selected seccomp profile, the worker's effective capabilities,
 * NoNewPrivs and seccomp mode, the protected `/tmp`, the pinned Codex CLI and
 * bundled Bubblewrap helper, and `codex sandbox` probes run as the provider
 * UID with that helper. It changes no cluster object; the probes use a
 * throwaway directory under the pod's `/tmp` and remove it.
 *
 * Usage (from packages/temporal): bun run promotion:sandbox-acceptance
 * Exits 1 when any check fails.
 */
import { z } from "zod/v4";
import pins from "#lib/agent-runner/codex-bubblewrap-pins.json" with { type: "json" };

const NAMESPACE = "temporal";
const DEPLOYMENT = "temporal-temporal-promotion-worker";
const PROVIDER_UID = 1001;
const POLICY_URL = new URL(
  "../../../homelab/src/talos/seccomp/promotion-policy.json",
  import.meta.url,
);

/** Linux capability numbers 0-40, in bit order. */
const CAPABILITY_NAMES = [
  "CHOWN DAC_OVERRIDE DAC_READ_SEARCH FOWNER FSETID KILL SETGID",
  "SETUID SETPCAP LINUX_IMMUTABLE NET_BIND_SERVICE NET_BROADCAST",
  "NET_ADMIN NET_RAW IPC_LOCK IPC_OWNER SYS_MODULE SYS_RAWIO",
  "SYS_CHROOT SYS_PTRACE SYS_PACCT SYS_ADMIN SYS_BOOT SYS_NICE",
  "SYS_RESOURCE SYS_TIME SYS_TTY_CONFIG MKNOD LEASE AUDIT_WRITE",
  "AUDIT_CONTROL SETFCAP MAC_OVERRIDE MAC_ADMIN SYSLOG WAKE_ALARM",
  "BLOCK_SUSPEND AUDIT_READ PERFMON BPF CHECKPOINT_RESTORE",
]
  .join(" ")
  .split(" ")
  .map((name) => `CAP_${name}`);

/** Decodes a /proc CapEff-style hex mask; an unknown bit fails loudly. */
export function decodeCapabilities(mask: string): string[] {
  if (!/^[0-9a-f]{16}$/u.test(mask)) {
    throw new Error(`Malformed capability mask ${mask}`);
  }
  const value = BigInt(`0x${mask}`);
  const names: string[] = [];
  for (let bit = 0n; value >> bit !== 0n; bit += 1n) {
    if (((value >> bit) & 1n) === 0n) continue;
    const name = CAPABILITY_NAMES[Number(bit)];
    if (name === undefined) {
      throw new Error(`Unknown capability bit ${bit.toString()}`);
    }
    names.push(name);
  }
  return names;
}

const SandboxModeSchema = z.enum([
  "read-only",
  "workspace-write",
  "workspace-write-network",
]);
export type SandboxMode = z.infer<typeof SandboxModeSchema>;
export const SANDBOX_MODES = SandboxModeSchema.options;
const SANDBOX_ARGS: Record<SandboxMode, readonly string[]> = {
  "read-only": [],
  "workspace-write": ["-c", 'sandbox_mode="workspace-write"'],
  "workspace-write-network": [
    "-c",
    'sandbox_mode="workspace-write"',
    "-c",
    "sandbox_workspace_write.network_access=true",
  ],
};

function shellQuote(value: string) {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** Runs inside the sandbox; prints one `key=value` per line. */
const INSIDE = [
  "echo uid=$(id -u)",
  "echo nonewprivs=$(grep NoNewPrivs /proc/self/status | tr -dc 0-9)",
  'echo ifaces=$(tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d " " | paste -sd, -)',
  // /proc/net follows the reader's network namespace; no route means no egress.
  "echo routes=$(tail -n +2 /proc/net/route | wc -l)",
  // The sandbox reuses the container's /proc, so /proc/1 is the container's
  // init; NSpid lists one PID per nested namespace level instead.
  "echo pidns_depth=$(($(grep NSpid /proc/self/status | wc -w) - 1))",
  // access(2) reports a read-only bind mount as EROFS without writing.
  "test -w /etc && echo etc=writable || echo etc=readonly",
  "test -w /app && echo app=writable || echo app=readonly",
  "test -w . && echo cwd=writable || echo cwd=readonly",
  // Only environments the provider UID can read count as exposed.
  String.raw`echo secrets=$(for e in /proc/[0-9]*/environ; do test -r "$e" && tr "\0" "\n" < "$e"; done | grep -c -E "API_KEY|TOKEN|SECRET|PASSWORD")`,
].join("; ");

/** The POSIX shell program `kubectl exec` runs in the worker container. */
export function probeScript(codexVersion: string, targetTriple: string) {
  const cli = `/app/node_modules/.bun/@openai+codex@${codexVersion}/node_modules/@openai/codex/bin/codex.js`;
  const helperDirectory = `/app/node_modules/.bun/@openai+codex@${codexVersion}-linux-x64/node_modules/@openai/codex/vendor/${targetTriple}/codex-resources`;
  const probes = SANDBOX_MODES.map((mode) =>
    [
      `echo "@probe ${mode}"`,
      `(cd "$T/w-${mode}" && setpriv --reuid ${String(PROVIDER_UID)} --regid ${String(PROVIDER_UID)} --clear-groups --no-new-privs env -i HOME="$T" CODEX_HOME="$T/ch" PATH="$HELPERS:/usr/local/bin:/usr/bin:/bin" bun "$CLI" sandbox ${SANDBOX_ARGS[mode].map((arg) => shellQuote(arg)).join(" ")} -- sh -c ${shellQuote(INSIDE)}) 2>&1`,
      `echo "@exit ${mode} $?"`,
    ].join("\n"),
  );
  return [
    "set -u",
    `CLI=${shellQuote(cli)}`,
    `HELPERS=${shellQuote(helperDirectory)}`,
    // tini's own command line also names the worker, so take its child.
    'WORKER=$(pgrep -P 1 -f "src/worker.ts" | head -1)',
    'for p in 1 "$WORKER"; do',
    '  echo "@process $p $(cat /proc/$p/comm)"',
    "  grep -E '^(Uid|CapEff|CapBnd|NoNewPrivs|Seccomp):' /proc/$p/status",
    "done",
    "echo \"@tmp $(stat -c '%U:%G %a' /tmp)\"",
    'echo "@codex $(bun "$CLI" --version)"',
    'echo "@helper $(sha256sum "$HELPERS/bwrap" | cut -d" " -f1)"',
    "T=$(mktemp -d /tmp/sandbox-acceptance.XXXXXX)",
    `mkdir -p "$T/ch" ${SANDBOX_MODES.map((mode) => `"$T/w-${mode}"`).join(
      " ",
    )}`,
    `chown -R ${String(PROVIDER_UID)}:${String(PROVIDER_UID)} "$T"`,
    ...probes,
    'rm -rf "$T"',
    'test -e "$T" && echo "@cleanup failed" || echo "@cleanup removed"',
  ].join("\n");
}

const ProcessStatus = z.object({
  pid: z.string(),
  command: z.string(),
  uid: z.string(),
  capEff: z.string(),
  capBnd: z.string(),
  noNewPrivs: z.string(),
  seccomp: z.string(),
});
export type ProcessStatus = z.infer<typeof ProcessStatus>;
type Probe = {
  exit: number;
  values: Record<string, string>;
  notes: string[];
};
export type ProbeOutput = {
  processes: ProcessStatus[];
  scalars: Record<string, string>;
  probes: Partial<Record<SandboxMode, Probe>>;
};
type Section = { marker: string; value: string; body: string[] };

const STATUS_KEYS: Record<string, keyof ProcessStatus> = {
  "Uid:": "uid",
  "CapEff:": "capEff",
  "CapBnd:": "capBnd",
  "NoNewPrivs:": "noNewPrivs",
  "Seccomp:": "seccomp",
};

/** Groups lines under the preceding \`@marker value\` header. */
function sections(text: string): Section[] {
  const result: Section[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("@")) {
      const [marker = "", ...rest] = trimmed.split(/\s+/u);
      result.push({ marker, value: rest.join(" "), body: [] });
    } else if (trimmed !== "") {
      result.at(-1)?.body.push(trimmed);
    }
  }
  return result;
}

function processStatus(section: Section): ProcessStatus {
  const [pid = "", ...command] = section.value.split(" ");
  const fields: Record<string, string> = { pid, command: command.join(" ") };
  for (const line of section.body) {
    const [key = "", first = ""] = line.split(/\s+/u);
    const name = STATUS_KEYS[key];
    if (name !== undefined) fields[name] = first;
  }
  return ProcessStatus.parse(fields);
}

const KEY_VALUE = /^(?<key>[a-z_]+)=(?<value>.*)$/u;

/** Splits a probe body into its `key=value` facts and other output. */
function probeBody(lines: readonly string[]) {
  const values: Record<string, string> = {};
  const notes: string[] = [];
  for (const line of lines) {
    const match = KEY_VALUE.exec(line)?.groups;
    if (match?.["key"] === undefined) notes.push(line);
    else values[match["key"]] = match["value"] ?? "";
  }
  return { values, notes };
}

/** Parses the probe script's marker sections; malformed output fails loudly. */
export function parseProbeOutput(text: string): ProbeOutput {
  const output: ProbeOutput = { processes: [], scalars: {}, probes: {} };
  for (const section of sections(text)) {
    switch (section.marker) {
      case "@process": {
        output.processes.push(processStatus(section));
        break;
      }
      case "@probe": {
        const mode = SandboxModeSchema.parse(section.value);
        output.probes[mode] = { exit: Number.NaN, ...probeBody(section.body) };
        break;
      }
      case "@exit": {
        const [mode, code] = section.value.split(" ");
        const probe = output.probes[SandboxModeSchema.parse(mode)];
        if (probe === undefined) throw new Error("Probe exit without start");
        probe.exit = Number(code);
        break;
      }
      default: {
        output.scalars[section.marker.slice(1)] = section.value;
      }
    }
  }
  return output;
}

export type Check = { name: string; ok: boolean; observed: string };
export type Expected = {
  localhostProfile: string;
  capabilities: readonly string[];
  codexVersion: string;
  helperSha256: string;
};

function check(name: string, ok: boolean, observed: unknown): Check {
  return {
    name,
    ok,
    observed:
      typeof observed === "string" ? observed : JSON.stringify(observed),
  };
}

const sameSet = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((entry) => right.includes(entry));

/** Pure acceptance rules; every failed rule keeps promotion work paused. */
export function evaluate(
  deployment: {
    localhostProfile: string;
    readyReplicas: number;
    replicas: number;
  },
  output: ProbeOutput,
  expected: Expected,
): Check[] {
  const checks = [
    check(
      "selected seccomp profile",
      deployment.localhostProfile === expected.localhostProfile,
      deployment.localhostProfile,
    ),
    check(
      "ready replicas",
      deployment.replicas > 0 &&
        deployment.readyReplicas === deployment.replicas,
      `${String(deployment.readyReplicas)}/${String(deployment.replicas)}`,
    ),
    check(
      "init and worker processes found",
      output.processes.length === 2 &&
        output.processes[0]?.pid === "1" &&
        output.processes[1]?.pid !== "1",
      output.processes.map((p) => `${p.pid}:${p.command}`),
    ),
  ];
  checks.push(
    ...output.processes.flatMap((status) =>
      processChecks(status, expected.capabilities),
    ),
  );
  checks.push(
    check(
      "/tmp is root-owned 1777",
      output.scalars["tmp"] === "root:root 1777",
      output.scalars["tmp"],
    ),
    check(
      "Codex CLI version",
      output.scalars["codex"] === `codex-cli ${expected.codexVersion}`,
      output.scalars["codex"],
    ),
    check(
      "bundled helper digest",
      output.scalars["helper"] === expected.helperSha256,
      output.scalars["helper"],
    ),
    check(
      "probe directory removed",
      output.scalars["cleanup"] === "removed",
      output.scalars["cleanup"],
    ),
  );
  checks.push(
    ...SANDBOX_MODES.flatMap((mode) =>
      sandboxChecks(mode, output.probes[mode]),
    ),
  );
  return checks;
}

function processChecks(
  status: ProcessStatus,
  capabilities: readonly string[],
): Check[] {
  const label = `${status.command} (pid ${status.pid})`;
  const effective = decodeCapabilities(status.capEff);
  const bounding = decodeCapabilities(status.capBnd);
  return [
    check(
      `${label} effective capabilities`,
      sameSet(effective, capabilities),
      effective,
    ),
    check(
      `${label} bounding capabilities`,
      sameSet(bounding, capabilities),
      bounding,
    ),
    check(`${label} NoNewPrivs`, status.noNewPrivs === "1", status.noNewPrivs),
    check(`${label} seccomp filter`, status.seccomp === "2", status.seccomp),
  ];
}

function sandboxChecks(mode: SandboxMode, probe: Probe | undefined): Check[] {
  const values = probe?.values ?? {};
  const networkDenied = mode !== "workspace-write-network";
  const cwd = mode === "read-only" ? "readonly" : "writable";
  const checks = [
    check(
      `${mode}: sandbox started`,
      probe?.exit === 0,
      probe === undefined
        ? "missing"
        : { exit: probe.exit, output: probe.notes },
    ),
    check(
      `${mode}: provider UID`,
      values["uid"] === String(PROVIDER_UID),
      values["uid"] ?? "",
    ),
    check(
      `${mode}: NoNewPrivs`,
      values["nonewprivs"] === "1",
      values["nonewprivs"] ?? "",
    ),
    check(
      `${mode}: private PID namespace`,
      Number(values["pidns_depth"]) >= 2,
      values["pidns_depth"] ?? "",
    ),
    check(
      `${mode}: /etc read-only`,
      values["etc"] === "readonly",
      values["etc"] ?? "",
    ),
    check(
      `${mode}: /app read-only`,
      values["app"] === "readonly",
      values["app"] ?? "",
    ),
    check(
      `${mode}: working directory ${cwd}`,
      values["cwd"] === cwd,
      values["cwd"] ?? "",
    ),
    check(
      `${mode}: no credential-named environment visible`,
      values["secrets"] === "0",
      values["secrets"] ?? "",
    ),
  ];
  if (networkDenied) {
    checks.push(
      check(
        `${mode}: network denied (no routes)`,
        values["routes"] === "0",
        `routes=${values["routes"] ?? ""} ifaces=${values["ifaces"] ?? ""}`,
      ),
    );
  }
  return checks;
}

const Policy = z.object({
  selected: z.string(),
  profiles: z.array(
    z.object({ profileName: z.string(), capabilities: z.array(z.string()) }),
  ),
});
const Deployment = z.object({
  spec: z.object({
    replicas: z.number().int(),
    template: z.object({
      spec: z.object({
        containers: z.array(
          z.object({
            name: z.string(),
            securityContext: z.object({
              seccompProfile: z.object({ localhostProfile: z.string() }),
            }),
          }),
        ),
      }),
    }),
  }),
  status: z.object({ readyReplicas: z.number().int().default(0) }),
});
const PodList = z.object({
  items: z.array(z.object({ metadata: z.object({ name: z.string() }) })),
});

async function kubectl(args: string[], input?: string) {
  const child = Bun.spawn(["kubectl", ...args], {
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0)
    throw new Error(`kubectl ${args[0] ?? ""} failed: ${stderr.trim()}`);
  return stdout;
}

if (import.meta.main) {
  const policy = Policy.parse(await Bun.file(POLICY_URL).json());
  const selected = policy.profiles.find(
    (profile) => profile.profileName === policy.selected,
  );
  if (selected === undefined)
    throw new Error("Promotion policy selects an undeclared profile");
  const x64 = pins.platforms.x64;
  const deployment = Deployment.parse(
    JSON.parse(
      await kubectl([
        "-n",
        NAMESPACE,
        "get",
        "deployment",
        DEPLOYMENT,
        "--output=json",
      ]),
    ),
  );
  const container = deployment.spec.template.spec.containers[0];
  if (container === undefined)
    throw new Error("Promotion deployment has no container");
  const pods = PodList.parse(
    JSON.parse(
      await kubectl([
        "-n",
        NAMESPACE,
        "get",
        "pods",
        "--selector=component=promotion-worker",
        "--field-selector=status.phase=Running",
        "--output=json",
      ]),
    ),
  );
  const pod = pods.items[0]?.metadata.name;
  if (pod === undefined) throw new Error("No running promotion pod");
  const output = parseProbeOutput(
    await kubectl(
      [
        "-n",
        NAMESPACE,
        "exec",
        "-i",
        pod,
        "-c",
        container.name,
        "--",
        "sh",
        "-s",
      ],
      probeScript(pins.codexVersion, x64.targetTriple),
    ),
  );
  const checks = evaluate(
    {
      localhostProfile:
        container.securityContext.seccompProfile.localhostProfile,
      readyReplicas: deployment.status.readyReplicas,
      replicas: deployment.spec.replicas,
    },
    output,
    {
      localhostProfile: `profiles/${policy.selected}`,
      capabilities: selected.capabilities,
      codexVersion: pins.codexVersion,
      helperSha256: x64.helperSha256,
    },
  );
  const passed = checks.every((entry) => entry.ok);
  process.stdout.write(
    `${JSON.stringify({ status: passed ? "accepted" : "rejected", pod, checks }, null, 2)}\n`,
  );
  if (!passed) process.exit(1);
}
