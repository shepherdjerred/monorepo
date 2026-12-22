import { describe, expect, it } from "vitest";
import {
  decodeCapabilities,
  evaluate,
  parseProbeOutput,
  probeScript,
  type Expected,
} from "./sandbox-acceptance.ts";

const CAPABILITIES = [
  "CAP_CHOWN",
  "CAP_DAC_OVERRIDE",
  "CAP_KILL",
  "CAP_SETGID",
  "CAP_SETUID",
];
const EXPECTED: Expected = {
  localhostProfile: "profiles/promotion-codex-01720-containerd-237-v1.json",
  capabilities: CAPABILITIES,
  codexVersion: "0.172.0",
  helperSha256: "a".repeat(64),
};
const DEPLOYMENT = {
  localhostProfile: EXPECTED.localhostProfile,
  readyReplicas: 1,
  replicas: 1,
};

function probe(mode: string, overrides: Record<string, string> = {}) {
  const values = {
    uid: "1001",
    nonewprivs: "1",
    ifaces:
      mode === "workspace-write-network"
        ? "lo,tunl0,sit0,ip6tnl0,eth0"
        : "lo,tunl0,sit0,ip6tnl0",
    routes: mode === "workspace-write-network" ? "3" : "0",
    pidns_depth: "2",
    etc: "readonly",
    app: "readonly",
    cwd: mode === "read-only" ? "readonly" : "writable",
    secrets: "0",
    ...overrides,
  };
  return [
    `@probe ${mode}`,
    ...Object.entries(values).map(([key, value]) => `${key}=${value}`),
    `@exit ${mode} 0`,
  ];
}

function fixture(
  replace: {
    tmp?: string;
    capEff?: string;
    readOnly?: Record<string, string>;
  } = {},
) {
  const process = (pid: string, command: string) => [
    `@process ${pid} ${command}`,
    "Uid:\t0\t0\t0\t0",
    `CapEff:\t${replace.capEff ?? "00000000000000e3"}`,
    "CapBnd:\t00000000000000e3",
    "NoNewPrivs:\t1",
    "Seccomp:\t2",
  ];
  return [
    ...process("1", "tini"),
    ...process("7", "bun"),
    `@tmp ${replace.tmp ?? "root:root 1777"}`,
    "@codex codex-cli 0.172.0",
    `@helper ${"a".repeat(64)}`,
    ...probe("read-only", replace.readOnly),
    ...probe("workspace-write"),
    ...probe("workspace-write-network"),
    "@cleanup removed",
  ].join("\n");
}

const failed = (text: string, deployment = DEPLOYMENT) =>
  evaluate(deployment, parseProbeOutput(text), EXPECTED)
    .filter((entry) => !entry.ok)
    .map((entry) => entry.name);

describe("decodeCapabilities", () => {
  it("decodes the promotion worker's five capabilities", () => {
    expect(decodeCapabilities("00000000000000e3")).toEqual(CAPABILITIES);
  });

  it("fails loudly on unknown bits and malformed masks", () => {
    expect(() => decodeCapabilities("0000020000000000")).toThrow("Unknown");
    expect(() => decodeCapabilities("e3")).toThrow("Malformed");
  });
});

describe("evaluate", () => {
  it("accepts the reviewed boundary", () => {
    expect(failed(fixture())).toEqual([]);
  });

  it("rejects a pod on another profile", () => {
    expect(
      failed(fixture(), {
        ...DEPLOYMENT,
        localhostProfile:
          "profiles/promotion-codex-01621-containerd-237-v1.json",
      }),
    ).toEqual(["selected seccomp profile"]);
  });

  it("rejects an extra effective capability", () => {
    expect(failed(fixture({ capEff: "00000000002000e3" }))).toEqual([
      "tini (pid 1) effective capabilities",
      "bun (pid 7) effective capabilities",
    ]);
  });

  it("rejects a probe that inspected init twice instead of the worker", () => {
    expect(
      failed(fixture().replace("@process 7 bun", "@process 1 tini")),
    ).toContain("init and worker processes found");
  });

  it("rejects an unprotected /tmp", () => {
    expect(failed(fixture({ tmp: "root:root 755" }))).toEqual([
      "/tmp is root-owned 1777",
    ]);
  });

  it("rejects sandbox network, write and namespace escapes", () => {
    expect(
      failed(
        fixture({
          readOnly: {
            routes: "3",
            etc: "writable",
            cwd: "writable",
            pidns_depth: "1",
            secrets: "2",
          },
        }),
      ),
    ).toEqual([
      "read-only: private PID namespace",
      "read-only: /etc read-only",
      "read-only: working directory readonly",
      "read-only: no credential-named environment visible",
      "read-only: network denied (no routes)",
    ]);
  });

  it("rejects a sandbox that did not start", () => {
    const text = fixture().replace("@exit read-only 0", "@exit read-only 1");
    expect(failed(text)).toContain("read-only: sandbox started");
  });
});

describe("probeScript", () => {
  it.skipIf(process.platform === "win32")("is valid POSIX shell", async () => {
    const child = Bun.spawn(["sh", "-n"], {
      stdin: new Blob([probeScript("0.172.0", "x86_64-unknown-linux-musl")]),
      stderr: "pipe",
      windowsHide: true,
    });
    expect(await new Response(child.stderr).text()).toBe("");
    expect(await child.exited).toBe(0);
  });
});
