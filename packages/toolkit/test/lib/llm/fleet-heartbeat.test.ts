import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleLlmCommand } from "#commands/llm.ts";
import { sendFleetHeartbeat } from "#lib/llm/fleet-heartbeat.ts";
import { isTrustedGatewayOrigin } from "#lib/llm/gateway-origin.ts";
import {
  DEFAULT_GATEWAY_ADMIN_URL,
  enableGatewayProxy,
  resolveGatewayProxyPaths,
} from "#lib/llm/proxy-env.ts";

const PEM = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";

const UNTRUSTED_URLS = [
  "https://gateway.example",
  "http://llm-gateway.tailnet-1a49.ts.net",
  "http://127.0.0.1:9999",
  "https://llm-gateway.tailnet-1a49.ts.net:8443",
  "https://llm-gateway.tailnet-1a49.ts.net.evil.example",
  "https://llm-gateway.tailnet-1a49.ts.net@evil.example",
];

const homes: string[] = [];

afterEach(async () => {
  await Promise.all(
    homes.splice(0).map((home) => rm(home, { recursive: true, force: true })),
  );
});

/** Runs `sync-ca` and returns every request that carried a credential. */
async function credentialedRequests(options: {
  readonly args?: readonly string[];
  readonly configAdminUrl?: string;
}) {
  const home = await mkdtemp(path.join(tmpdir(), "fleet-heartbeat-"));
  homes.push(home);
  const env = { HOME: home, USERPROFILE: home, PATH: "/usr/local/bin" };
  const paths = resolveGatewayProxyPaths({ env });
  await enableGatewayProxy({ paths, adminUrl: options.configAdminUrl });
  const urls: string[] = [];
  const credentialed: { url: string; redirect: string | undefined }[] = [];
  await handleLlmCommand("proxy", ["sync-ca", ...(options.args ?? [])], {
    paths,
    env,
    platform: "linux",
    heartbeatToken: "tok-123",
    readFileText: () => Promise.resolve(PEM),
    whichImpl: () => null,
    stdout: vi.fn(),
    fetchImpl: (url, init) => {
      urls.push(url);
      if (new Headers(init?.headers).has("authorization")) {
        credentialed.push({ url, redirect: init?.redirect });
      }
      return Promise.resolve(new Response(PEM));
    },
  });
  return { urls, credentialed };
}

describe("fleet heartbeat token destination", () => {
  it("accepts only the gateway origin over HTTPS", () => {
    expect(isTrustedGatewayOrigin(DEFAULT_GATEWAY_ADMIN_URL)).toBe(true);
    expect(isTrustedGatewayOrigin(`${DEFAULT_GATEWAY_ADMIN_URL}/`)).toBe(true);
    for (const url of [...UNTRUSTED_URLS, "not a url"]) {
      expect(isTrustedGatewayOrigin(url), url).toBe(false);
    }
  });

  it.each(UNTRUSTED_URLS)(
    "syncs the CA from %s without sending the token",
    async (url) => {
      const viaFlag = await credentialedRequests({ args: ["--url", url] });
      expect(viaFlag).toEqual({ urls: [`${url}/ca.pem`], credentialed: [] });
      const viaConfig = await credentialedRequests({ configAdminUrl: url });
      expect(viaConfig).toEqual({ urls: [`${url}/ca.pem`], credentialed: [] });
    },
  );

  it("sends the token to the gateway and refuses redirects", async () => {
    const { credentialed } = await credentialedRequests({});
    expect(credentialed).toEqual([
      {
        url: `${DEFAULT_GATEWAY_ADMIN_URL}/internal/v1/fleet/heartbeat`,
        redirect: "error",
      },
    ]);
  });

  it("does not carry the token to a redirect target", async () => {
    const received: { path: string; authorized: boolean }[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const { pathname } = new URL(request.url);
        received.push({
          path: pathname,
          authorized: request.headers.has("authorization"),
        });
        return pathname === "/stolen"
          ? new Response("ok")
          : Response.redirect(new URL("/stolen", request.url).href, 307);
      },
    });
    try {
      // Stand in for the gateway with a real server and Bun's real fetch.
      const result = await sendFleetHeartbeat({
        adminUrl: DEFAULT_GATEWAY_ADMIN_URL,
        token: "tok-123",
        payload: {
          host: "macbook",
          toolkit_version: "0.1.0",
          proxy_enabled: true,
          ca_not_after: null,
          installed_clis: [],
        },
        fetchImpl: (url, init) =>
          fetch(new URL(new URL(url).pathname, server.url), init),
      });
      expect(result).toEqual({ sent: false, reason: "network_error" });
      expect(received).toEqual([
        { path: "/internal/v1/fleet/heartbeat", authorized: true },
      ]);
    } finally {
      await server.stop(true);
    }
  });
});
