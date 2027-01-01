import { isPrivateOrReservedIp } from "@shepherdjerred/errors-config/ssrf";
import { describe, expect, it } from "vitest";
import { assertSafeHttpsUrl } from "./http.ts";
import { ConnectorAuthError } from "@shepherdjerred/finance/connectors/ports/types.ts";

describe("isPrivateOrReservedIp", () => {
  it("allows public IPv4, public IPv6, and public IPv4-mapped IPv6 addresses", () => {
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("1.1.1.1")).toBe(false);
    expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    expect(isPrivateOrReservedIp("2606:4700:4700::1111")).toBe(false);
    expect(isPrivateOrReservedIp("::ffff:8.8.8.8")).toBe(false);
    expect(isPrivateOrReservedIp("::ffff:0808:0808")).toBe(false);
  });

  it("blocks private/reserved IPv4, IPv4-mapped IPv6, and private IPv6 addresses", () => {
    for (const ip of [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:7f00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "::ffff:a00:1",
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "ff02::1",
      "64:ff9b::1",
    ]) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be blocked`).toBe(
        true,
      );
    }
  });
});

describe("assertSafeHttpsUrl", () => {
  it("allows public IPv4 literal URLs and public hostnames", () => {
    const google = assertSafeHttpsUrl({
      rawUrl: "https://8.8.8.8/v1/accounts",
      adapterKey: "test",
      endpoint: "accounts",
    });
    expect(google.hostname).toBe("8.8.8.8");

    const cloudflare = assertSafeHttpsUrl({
      rawUrl: "https://1.1.1.1/api",
      adapterKey: "test",
      endpoint: "accounts",
    });
    expect(cloudflare.hostname).toBe("1.1.1.1");

    const domain = assertSafeHttpsUrl({
      rawUrl: "https://api.example.com/v1/accounts",
      adapterKey: "test",
      endpoint: "accounts",
    });
    expect(domain.hostname).toBe("api.example.com");
  });

  it("blocks private IPv4, IPv4-mapped IPv6, and private IPv6 URLs", () => {
    for (const rawUrl of [
      "https://127.0.0.1/admin",
      "https://10.0.0.1/internal",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::ffff:127.0.0.1]/admin",
      "https://[::ffff:10.0.0.1]/internal",
      "https://[::ffff:169.254.169.254]/latest/meta-data/",
      "https://[::ffff:7f00:1]/admin",
      "https://[::1]/admin",
      "https://[fc00::1]/internal",
      "https://[fe80::1]/link-local",
    ]) {
      expect(
        () =>
          assertSafeHttpsUrl({
            rawUrl,
            adapterKey: "test",
            endpoint: "accounts",
          }),
        `expected ${rawUrl} to throw`,
      ).toThrow(ConnectorAuthError);
    }
  });
});
