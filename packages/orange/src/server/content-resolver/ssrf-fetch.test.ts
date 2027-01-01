import type { SsrfFetchOptions } from "@shepherdjerred/errors-config/ssrf";
import { describe, expect, test } from "vitest";
import { isBlockedIpAddress, ssrfSafeFetch } from "./ssrf-fetch.ts";

const PUBLIC_IP = "93.184.215.14";

function htmlResponse(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/html" } });
}

function redirectTo(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

function createNetwork(
  respond: (url: string) => Response,
  dns: Readonly<Record<string, readonly string[]>> = {},
) {
  const requested: string[] = [];
  const options: SsrfFetchOptions = {
    lookup: (hostname) =>
      Promise.resolve(
        (dns[hostname] ?? [PUBLIC_IP]).map((address) => ({ address })),
      ),
    fetchImpl: Object.assign(
      (input: string | URL | Request) => {
        const url = input instanceof Request ? input.url : String(input);
        requested.push(url);
        return Promise.resolve(respond(url));
      },
      { preconnect: fetch.preconnect },
    ),
  };
  return { requested, options };
}

describe("blocked addresses", () => {
  test.each([
    "127.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "100.64.0.1",
    "100.127.255.255",
    "169.254.169.254",
    "192.0.0.8",
    "198.18.0.1",
    "224.0.0.1",
    "::1",
    "::",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1%eth0",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:a00:1",
    "64:ff9b::a00:1",
    "2002:a00:1::1",
    "[::1]",
    "not-an-ip",
    "",
  ])("blocks %j", (address) => {
    expect(isBlockedIpAddress(address)).toBe(true);
  });

  test.each([
    PUBLIC_IP,
    "172.15.0.1",
    "172.32.0.1",
    "100.63.0.1",
    "100.128.0.1",
    "2606:4700::1111",
  ])("allows %s", (address) => {
    expect(isBlockedIpAddress(address)).toBe(false);
  });
});

describe("request targets", () => {
  test.each([
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://10.0.0.5/admin",
    "http://169.254.169.254/latest/meta-data",
    "http://[::1]/",
    "http://[::ffff:192.168.0.1]/",
    "http://localhost/",
    "http://api.localhost./",
    "http://postgres.orange.svc.cluster.local/",
    "http://metadata.google.internal/",
    "ftp://example.com/file",
    "file:///etc/passwd",
    "data:text/html,hello",
    "not a url",
  ])("never requests %s", async (url) => {
    const { requested, options } = createNetwork(() => htmlResponse("secret"));
    const result = await ssrfSafeFetch(url, options);
    expect(result).toMatchObject({ ok: false, status: 0, body: "" });
    expect(requested).toEqual([]);
  });

  test("rejects a hostname when any of its addresses is private", async () => {
    const { requested, options } = createNetwork(() => htmlResponse("secret"), {
      "rebind.example.com": [PUBLIC_IP, "10.0.0.5"],
    });
    const result = await ssrfSafeFetch("https://rebind.example.com/", options);
    expect(result.error).toBe("DNS resolved to blocked IP address");
    expect(requested).toEqual([]);
  });

  test("rejects a hostname that does not resolve", async () => {
    const { requested, options } = createNetwork(() => htmlResponse("x"), {
      "gone.example.com": [],
    });
    const result = await ssrfSafeFetch("https://gone.example.com/", options);
    expect(result.ok).toBe(false);
    expect(requested).toEqual([]);
  });

  test("upgrades http on the default port to https", async () => {
    const { requested, options } = createNetwork(() => htmlResponse("hello"));
    const result = await ssrfSafeFetch("http://example.com:80/a?b=1", options);
    expect(result).toMatchObject({
      ok: true,
      body: "hello",
      finalUrl: "https://example.com/a?b=1",
    });
    expect(requested).toEqual(["https://example.com/a?b=1"]);
  });
});

describe("redirects", () => {
  test("follows a relative redirect and reports the final URL", async () => {
    const { options } = createNetwork((url) =>
      url.endsWith("/old") ? redirectTo("/new") : htmlResponse("moved"),
    );
    const result = await ssrfSafeFetch("https://example.com/old", options);
    expect(result).toMatchObject({
      ok: true,
      body: "moved",
      finalUrl: "https://example.com/new",
    });
  });

  test.each(["http://169.254.169.254/", "https://inside.example.com/"])(
    "stops at a redirect to private target %s",
    async (target) => {
      const { requested, options } = createNetwork(() => redirectTo(target), {
        "inside.example.com": ["192.168.1.10"],
      });
      const result = await ssrfSafeFetch("https://example.com/", options);
      expect(result.ok).toBe(false);
      expect(requested).toEqual(["https://example.com/"]);
    },
  );

  test("gives up after the redirect limit", async () => {
    const { requested, options } = createNetwork(() => redirectTo("/again"));
    const result = await ssrfSafeFetch("https://example.com/", {
      ...options,
      maxRedirects: 2,
    });
    expect(result).toMatchObject({ ok: false, error: "Too many redirects" });
    expect(requested).toHaveLength(3);
  });
});

describe("response bodies", () => {
  // 7 cuts through a chunk; 10 lands exactly on a chunk boundary.
  test.each([7, 10])(
    "stops an endless body at %i bytes and closes it",
    async (maxBytes) => {
      let cancelled = false;
      const endless = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode("abcde"));
        },
        cancel() {
          cancelled = true;
        },
      });
      const { options } = createNetwork(
        () =>
          new Response(endless, { headers: { "content-type": "text/plain" } }),
      );
      const result = await ssrfSafeFetch("https://example.com/", {
        ...options,
        maxBytes,
      });
      expect(result.body).toBe("abcdeabcde".slice(0, maxBytes));
      expect(cancelled).toBe(true);
    },
  );

  test("drops NUL characters, which PostgreSQL text cannot store", async () => {
    const { options } = createNetwork(() => htmlResponse("a\0b"));
    const result = await ssrfSafeFetch("https://example.com/", options);
    expect(result.body).toBe("ab");
  });

  test.each(["application/pdf", "image/png", "application/octet-stream", ""])(
    "rejects content type %j",
    async (contentType) => {
      const { options } = createNetwork(
        () =>
          new Response(new Uint8Array([1, 2, 3]), {
            headers: { "content-type": contentType },
          }),
      );
      const result = await ssrfSafeFetch("https://example.com/", options);
      expect(result).toMatchObject({ ok: false, status: 200, body: "" });
      expect(result.error).toContain("Unsupported content type");
    },
  );

  test("keeps the body of an error page but marks it not ok", async () => {
    const { options } = createNetwork(
      () =>
        new Response("subscribe", {
          status: 403,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
    );
    const result = await ssrfSafeFetch("https://example.com/", options);
    expect(result).toMatchObject({ ok: false, status: 403, body: "subscribe" });
  });

  test("reports a failed connection instead of throwing", async () => {
    const { options } = createNetwork(() => {
      throw new Error("connection reset");
    });
    const result = await ssrfSafeFetch("https://example.com/", options);
    expect(result).toMatchObject({ ok: false, error: "Fetch failed" });
  });
});
