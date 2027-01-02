import { describe, expect, test } from "vitest";
import {
  assertPublicHostnameResolves,
  isForbiddenHostname,
  isPrivateOrReservedIp,
  resolveNormalizedIp,
  safeFetch,
  SsrfBlockedError,
  validatePublicUrl,
} from "@shepherdjerred/errors-config/ssrf";

async function publicLookup(hostname: string): Promise<readonly string[]> {
  return hostname === "example.com" || hostname === "cdn.example.com"
    ? ["93.184.216.34"]
    : [];
}

describe("isPrivateOrReservedIp and resolveNormalizedIp", () => {
  test("blocks IPv4 loopback, RFC1918, link-local/metadata, CGNAT/Tailscale, multicast, and reserved ranges", () => {
    const blockedIpv4 = [
      "0.0.0.0",
      "0.12.34.56",
      "10.0.0.1",
      "10.255.255.254",
      "100.64.0.1",
      "100.100.100.100",
      "100.127.255.254",
      "127.0.0.1",
      "127.255.255.255",
      "169.254.169.254",
      "169.254.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.0.0.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.255.254",
      "224.0.0.1",
      "239.255.255.250",
      "240.0.0.1",
      "255.255.255.255",
    ];
    for (const ip of blockedIpv4) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be blocked`).toBe(
        true,
      );
    }
  });

  test("allows public IPv4 addresses including boundaries adjacent to CGNAT and RFC1918", () => {
    const publicIpv4 = [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "100.63.255.255",
      "100.128.0.1",
      "172.15.255.254",
      "172.32.0.1",
      "192.0.1.1",
      "198.17.255.255",
      "198.20.0.1",
    ];
    for (const ip of publicIpv4) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be allowed`).toBe(
        false,
      );
    }
  });

  test("blocks IPv6 ULA, loopback, link-local, multicast, NAT64, 6to4, IPv4-mapped private, and non-IP strings", () => {
    const blockedIpv6 = [
      "::",
      "::1",
      "[::1]",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fe80::1%lo0",
      "ff02::1",
      "64:ff9b::a00:1",
      "100::1",
      "2002:a00:1::1",
      "::ffff:127.0.0.1",
      "::FFFF:100.64.0.42",
      "::ffff:169.254.169.254",
      "::ffff:7f00:1",
      "::ffff:a00:1",
      "0:0:0:0:0:ffff:10.0.0.5",
      "0:0:0:0:0:ffff:7f00:1",
      "not-an-ip",
      "",
    ];
    for (const ip of blockedIpv6) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be blocked`).toBe(
        true,
      );
    }
  });

  test("allows public IPv6 and public IPv4-mapped IPv6 addresses", () => {
    expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(
      false,
    );
    expect(isPrivateOrReservedIp("2606:4700::1111")).toBe(false);
    expect(isPrivateOrReservedIp("::ffff:93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("::ffff:8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("::ffff:0808:0808")).toBe(false);
    expect(resolveNormalizedIp("[::ffff:7f00:1]")).toEqual({
      address: "127.0.0.1",
      family: "ipv4",
    });
    expect(resolveNormalizedIp("  93.184.216.34  ")).toEqual({
      address: "93.184.216.34",
      family: "ipv4",
    });
    expect(resolveNormalizedIp("[2606:4700::1111%eth0]")).toEqual({
      address: "2606:4700::1111",
      family: "ipv6",
    });
    expect(resolveNormalizedIp("[::1")).toBeUndefined();
    expect(resolveNormalizedIp("::1]")).toBeUndefined();
    expect(resolveNormalizedIp("0:0:0:0:0:ffff:93.184.216.34")).toEqual({
      address: "93.184.216.34",
      family: "ipv4",
    });
    expect(resolveNormalizedIp("::ffff:0.0.0.0")).toEqual({
      address: "0.0.0.0",
      family: "ipv4",
    });
    expect(resolveNormalizedIp("::ffff:255.255.255.255")).toEqual({
      address: "255.255.255.255",
      family: "ipv4",
    });
    // Non-mapped IPv6 addresses with non-zero prefix groups or non-ffff 6th group stay IPv6
    for (const nonMapped of [
      "1:0:0:0:0:ffff:93.184.216.34",
      "0:1:0:0:0:ffff:93.184.216.34",
      "0:0:1:0:0:ffff:93.184.216.34",
      "0:0:0:1:0:ffff:93.184.216.34",
      "0:0:0:0:1:ffff:93.184.216.34",
      "0:0:0:0:0:fffe:93.184.216.34",
    ]) {
      expect(resolveNormalizedIp(nonMapped)).toEqual({
        address: nonMapped,
        family: "ipv6",
      });
    }
    expect(resolveNormalizedIp("not-an-ip")).toBeUndefined();
  });
});

describe("isForbiddenHostname and validatePublicUrl", () => {
  test("blocks localhost, metadata, local/internal/cluster/home.arpa and extra suffixes", () => {
    expect(isForbiddenHostname("localhost")).toBe(true);
    expect(isForbiddenHostname("api.localhost.")).toBe(true);
    expect(isForbiddenHostname("metadata.google.internal")).toBe(true);
    expect(isForbiddenHostname("printer.local")).toBe(true);
    expect(isForbiddenHostname("svc.default.svc.cluster.local")).toBe(true);
    expect(isForbiddenHostname("router.home.arpa")).toBe(true);
    expect(isForbiddenHostname("example.com")).toBe(false);
    expect(isForbiddenHostname("box.tailnet.ts.net", [".ts.net"])).toBe(true);
  });

  test("validates schemes, credentials, ports, HTTP upgrade, and IP literals", () => {
    const rejected = [
      "not a url",
      "ftp://example.com/feed.xml",
      "file:///etc/passwd",
      "data:text/html,hello",
      "https://user:pass@example.com/feed.xml",
      "http://example.com:8080/feed.xml",
      "https://example.com:8443/feed.xml",
      "http://169.254.169.254/latest/meta-data/",
      "http://2130706433/",
      "http://0x7f000001/",
      "https://[::ffff:127.0.0.1]/admin",
      "https://[::1]/admin",
    ];
    for (const url of rejected) {
      expect(() => validatePublicUrl(url), `expected ${url} to throw`).toThrow(
        SsrfBlockedError,
      );
    }

    expect(
      validatePublicUrl("http://example.com:80/a?b=1", {
        upgradeHttpToHttps: true,
      }).href,
    ).toBe("https://example.com/a?b=1");

    expect(
      validatePublicUrl("https://u:p@bridge.example.com/api", {
        allowedProtocols: ["https:"],
        allowCredentials: true,
      }).hostname,
    ).toBe("bridge.example.com");

    expect(() =>
      validatePublicUrl("http://example.com/", {
        allowedProtocols: ["https:"],
      }),
    ).toThrow(SsrfBlockedError);
  });
});

describe("assertPublicHostnameResolves and safeFetch", () => {
  test("blocks empty DNS responses, DNS errors, and DNS responses containing any private IP", async () => {
    await expect(
      assertPublicHostnameResolves("empty.example.org", async () => []),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    await expect(
      assertPublicHostnameResolves("err.example.org", async () => {
        throw new Error("ENOTFOUND");
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    await expect(
      assertPublicHostnameResolves("rebind.example.org", async () => [
        "93.184.216.34",
        "10.0.0.8",
      ]),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    await expect(
      assertPublicHostnameResolves("metadata.example.org", async () => [
        "169.254.169.254",
      ]),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  test("follows public redirects manually and blocks redirects to private IPs or exceeding limit", async () => {
    const visited: string[] = [];
    const okResult = await safeFetch("http://example.com:80/rss", {
      lookupHost: publicLookup,
      fetchImpl: async (url) => {
        visited.push(url);
        if (url === "http://example.com/rss") {
          return new Response(null, {
            status: 301,
            headers: { Location: "https://cdn.example.com:443/atom.xml" },
          });
        }
        return new Response("<feed/>", { status: 200 });
      },
    });

    expect(okResult.status).toBe(200);
    expect(okResult.finalUrl).toBe("https://cdn.example.com/atom.xml");
    expect(okResult.body).toBe("<feed/>");
    expect(visited).toEqual([
      "http://example.com/rss",
      "https://cdn.example.com/atom.xml",
    ]);

    await expect(
      safeFetch("https://example.com/evil-redirect", {
        lookupHost: publicLookup,
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { Location: "http://169.254.169.254/latest/meta-data/" },
          }),
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);

    await expect(
      safeFetch("https://example.com/loop", {
        maxRedirects: 2,
        lookupHost: publicLookup,
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { Location: "/loop" },
          }),
      }),
    ).rejects.toBeInstanceOf(SsrfBlockedError);
  });

  test("supports throw and truncate bounded body reading with optional NUL stripping", async () => {
    let cancelled = false;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(600));
      },
      cancel() {
        cancelled = true;
      },
    });

    await expect(
      safeFetch("https://example.com/huge.xml", {
        maxBytes: 1024,
        lookupHost: publicLookup,
        fetchImpl: async () => new Response(oversizedStream, { status: 200 }),
      }),
    ).rejects.toThrow(/exceeded maximum size/iu);
    expect(cancelled).toBe(true);

    let truncatedCancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("a\0cde"));
      },
      cancel() {
        truncatedCancelled = true;
      },
    });
    const truncated = await safeFetch("https://example.com/page", {
      maxBytes: 7,
      onExceed: "truncate",
      stripNul: true,
      lookupHost: publicLookup,
      fetchImpl: async () => new Response(endless, { status: 200 }),
    });
    expect(truncated.body).toBe("acdea");
    expect(truncatedCancelled).toBe(true);
  });
});
