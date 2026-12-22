import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { PROD_NODE_INTERNAL_IP } from "homelab/src/node-addresses.ts";
import { readNodeIpv6, selectNodeIpv6 } from "./ddns-talos.ts";

const BARE_TALOS_NODE_PATTERN =
  /--(?:nodes|endpoints)(?:=|\s+|["'`]\s*,\s*["'`])(torvalds|liskov)(?=["'`]|(?![.\w-]))/gu;

function findBareTalosNodeReferences(source: string): string[] {
  if (!source.includes("talosctl")) {
    return [];
  }
  return [...source.matchAll(BARE_TALOS_NODE_PATTERN)].map((match) => match[0]);
}

const address = (ip: string, flags = "permanent", linkName = "eno1") => ({
  spec: { address: ip, family: "inet6", linkName, flags },
});
const ipv4 = {
  spec: {
    address: "192.168.1.81/24",
    family: "inet4",
    linkName: "eno1",
    flags: "permanent",
  },
};
const noRoute = {
  spec: {
    dst: "192.168.1.0/24",
    family: "inet4",
    outLinkName: "eno1",
    table: "main",
    type: "unicast",
  },
};
const defaultRoute = {
  spec: {
    dst: "",
    family: "inet6",
    outLinkName: "eno1",
    table: "main",
    type: "unicast",
  },
};

describe("Torvalds IPv6 observation", () => {
  test("returns the single public address with a default route", () => {
    expect(
      selectNodeIpv6(
        [ipv4, address("2606:4700::1234/64"), address("fd27::1/64")],
        [noRoute, defaultRoute],
      ),
    ).toBe("2606:4700::1234");
  });
  test("confirms no public IPv6 only when both address and route are absent", () => {
    expect(
      selectNodeIpv6(
        [ipv4, address("fd27::1/64"), address("fe80::1/64")],
        [noRoute],
      ),
    ).toBeNull();
    expect(() => selectNodeIpv6([ipv4], [defaultRoute])).toThrow();
  });
  test("fails closed for missing, ambiguous, or inconsistent inventory", () => {
    expect(() => selectNodeIpv6([], [noRoute])).toThrow();
    expect(() =>
      selectNodeIpv6([ipv4, address("malformed")], [noRoute]),
    ).toThrow("Malformed IPv6 address");
    expect(() =>
      selectNodeIpv6([address("2606:4700::1/64", "tentative")], [defaultRoute]),
    ).toThrow();
    expect(() =>
      selectNodeIpv6(
        [ipv4, address("2606:4700::1/64"), address("2606:4700::2/64")],
        [defaultRoute],
      ),
    ).toThrow();
    expect(() =>
      selectNodeIpv6([ipv4, address("2606:4700::1/64")], [noRoute]),
    ).toThrow();
  });
});

describe("readNodeIpv6", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("queries torvalds over its Tailscale InternalIP rather than hostname", async () => {
    const realSpawn = Bun.spawn;
    const invocations: string[][] = [];
    vi.spyOn(Bun, "spawn").mockImplementation((cmd) => {
      const argv = Array.isArray(cmd) ? cmd.map(String) : [];
      invocations.push(argv);
      const resource = argv[4];
      const payload =
        resource === "addresses"
          ? JSON.stringify(ipv4) +
            "\n" +
            JSON.stringify(address("2606:4700::1234/64"))
          : JSON.stringify(defaultRoute);
      return realSpawn(["sh", "-c", 'printf "%s" "$OUT"'], {
        stdout: "pipe",
        stderr: "pipe",
        env: { ...Bun.env, OUT: payload },
      });
    });

    await expect(readNodeIpv6()).resolves.toBe("2606:4700::1234");
    expect(invocations).toEqual([
      [
        "talosctl",
        "--nodes",
        PROD_NODE_INTERNAL_IP,
        "get",
        "addresses",
        "-o",
        "json",
      ],
      [
        "talosctl",
        "--nodes",
        PROD_NODE_INTERNAL_IP,
        "get",
        "routes",
        "-o",
        "json",
      ],
    ]);
  });
});

describe("talosctl no-bare-node conformance", () => {
  test("detects bare torvalds/liskov node flags while permitting IPs and tailnet FQDNs", () => {
    expect(
      findBareTalosNodeReferences(
        'Bun.spawn(["talosctl", "--nodes", "torvalds", "get", "addresses"])',
      ),
    ).toEqual(['--nodes", "torvalds']);
    expect(
      findBareTalosNodeReferences(
        'Bun.spawn(["talosctl", "--endpoints=liskov", "health"])',
      ),
    ).toEqual(["--endpoints=liskov"]);
    expect(
      findBareTalosNodeReferences(
        'Bun.spawn(["talosctl", "--nodes", "torvalds.tailnet-1a49.ts.net", "health"])',
      ),
    ).toEqual([]);
    expect(
      findBareTalosNodeReferences(
        'Bun.spawn(["talosctl", "--nodes", PROD_NODE_INTERNAL_IP, "get", "routes"])',
      ),
    ).toEqual([]);
  });

  test("no talosctl invocation in packages/temporal/src/ passes bare torvalds or liskov", async () => {
    const srcRoot = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "../..",
    );
    const glob = new Bun.Glob("**/*.ts");
    const violations: string[] = [];

    for await (const relPath of glob.scan(srcRoot)) {
      if (relPath.endsWith(".test.ts") || relPath.endsWith(".spec.ts")) {
        continue;
      }
      const source = await Bun.file(path.join(srcRoot, relPath)).text();
      for (const match of findBareTalosNodeReferences(source)) {
        violations.push(`${relPath}: ${match}`);
      }
    }

    expect(violations).toEqual([]);
  });
});
