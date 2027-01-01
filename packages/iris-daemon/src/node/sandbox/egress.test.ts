import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPrivateAddressList,
  decideEgress,
} from "#src/node/sandbox/egress-policy.ts";
import {
  startEgressProxy,
  type EgressProxy,
} from "#src/node/sandbox/egress-proxy.ts";

const privateAddresses = createPrivateAddressList(["2001:db8:7::5/64"]);

async function decide(host: string, answers: readonly string[] = []) {
  const decision = await decideEgress(host, 443, {
    privateAddresses,
    resolve: () => Promise.resolve(answers),
  });
  return decision.ok;
}

describe("egress policy", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.4",
    "100.100.100.100",
    "192.168.1.1",
    "169.254.169.254",
    "0.0.0.0",
    "::1",
    "[::1]",
    "fd7a:115c:a1e0::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::7f00:1",
    "2001:db8:7::99",
    "localhost",
    "jobs",
    "jobs.tailnet-1a49.ts.net",
    "JOBS.tailnet-1a49.ts.net.",
    "printer.local",
  ])("refuses %s", async (host) => {
    expect(await decide(host, ["203.0.113.5"])).toBe(false);
  });

  it("allows public hosts and returns the addresses it checked", async () => {
    expect(
      await decideEgress("example.com", 443, {
        privateAddresses,
        resolve: () => Promise.resolve(["203.0.113.5"]),
      }),
    ).toEqual({ ok: true, addresses: ["203.0.113.5"] });
  });

  it("refuses a public name when any answer is private", async () => {
    expect(
      await decide("rebind.example.com", ["203.0.113.5", "127.0.0.1"]),
    ).toBe(false);
  });

  it("allows only Artifacts on the tailnet, only over HTTPS", async () => {
    const options = {
      privateAddresses,
      resolve: () => Promise.resolve(["100.64.0.9"]),
    };
    const host = "artifacts.tailnet-1a49.ts.net";
    const https = await decideEgress(host, 443, options);
    const ssh = await decideEgress(host, 22, options);
    expect([https.ok, ssh.ok]).toEqual([true, false]);
  });
});

async function isApprovable(host: string, port: number, answers: string[]) {
  const decision = await decideEgress(host, port, {
    privateAddresses,
    ownAddresses: ["100.64.0.1", "fd7a:115c:a1e0::1"],
    resolve: () => Promise.resolve(answers),
  });
  return !decision.ok && decision.site !== undefined;
}

describe("homelab sites that can be approved", () => {
  const site = "grafana.example.ts.net";

  it("are HTTPS sites on another tailnet machine", async () => {
    expect(await isApprovable(site, 443, ["100.64.0.9"])).toBe(true);
    expect(
      await isApprovable(site, 443, ["100.64.0.9", "fd7a:115c:a1e0::9"]),
    ).toBe(true);
  });

  it.each([
    ["SSH", site, 22, ["100.64.0.9"]],
    ["another port", site, 8443, ["100.64.0.9"]],
    ["this Mac", "jobs.example.ts.net", 443, ["100.64.0.1"]],
    ["this Mac over IPv6", site, 443, ["100.64.0.9", "fd7a:115c:a1e0::1"]],
    ["this Mac as a mapped address", site, 443, ["::ffff:100.64.0.1"]],
    ["this Mac by an outside name", "a.example.com", 443, ["100.64.0.1"]],
    ["the home network", "router.local", 443, ["192.168.1.1"]],
    ["a loopback name", "a.localhost", 443, ["127.0.0.1"]],
    ["a bare address", "100.64.0.9", 443, []],
    ["a name that doesn't resolve", site, 443, []],
  ])("never %s", async (_name, host, port, answers) => {
    expect(await isApprovable(host, port, answers)).toBe(false);
  });
});

describe("egress proxy", () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((stop) => stop()));
  });

  async function start(
    decision: Parameters<typeof startEgressProxy>[0],
  ): Promise<EgressProxy> {
    const proxy = await startEgressProxy(decision);
    cleanups.push(proxy.stop);
    return proxy;
  }

  it("forwards to the checked address and explains a refusal", async () => {
    const upstream = createServer((req, res) => {
      res.end(`host=${req.headers.host ?? ""}`);
    });
    await new Promise<void>((resolve) => {
      upstream.listen(0, "127.0.0.1", resolve);
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          upstream.close(() => {
            resolve();
          });
        }),
    );
    const address = upstream.address();
    const port = typeof address === "object" ? (address?.port ?? 0) : 0;
    const proxy = await start((host) =>
      Promise.resolve(
        host === "allowed.example.com"
          ? { ok: true, addresses: ["127.0.0.1"] }
          : { ok: false, reason: `${host} is private` },
      ),
    );
    const via = { proxy: `http://127.0.0.1:${String(proxy.port)}` };

    const allowed = await fetch(
      `http://allowed.example.com:${String(port)}/`,
      via,
    );
    expect(await allowed.text()).toBe(
      `host=allowed.example.com:${String(port)}`,
    );
    const refused = await fetch(
      `http://home.example.com:${String(port)}/`,
      via,
    );
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("home.example.com is private");
  });
});
