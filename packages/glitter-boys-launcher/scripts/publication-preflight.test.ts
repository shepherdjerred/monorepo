import { expect, test } from "vitest";
import {
  publicationPreflight,
  verifyHelpGuides,
} from "@shepherdjerred/root-scripts/release/publish-launcher.ts";

type FetchInput = string | URL | Request;
const urlOf = (input: FetchInput) =>
  input instanceof Request ? input.url : String(input);
function stubFetch(
  respond: (
    input: FetchInput,
    init: RequestInit | undefined,
  ) => Response | Promise<Response>,
): typeof fetch {
  return Object.assign(
    async (input: FetchInput, init?: RequestInit) => respond(input, init),
    { preconnect: fetch.preconnect },
  );
}

test("a missing bucket cannot be mistaken for an unused release version", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = Bun.env["SEAWEEDFS_SITES_ACCESS_KEY_ID"];
  const originalSecret = Bun.env["SEAWEEDFS_SITES_SECRET_ACCESS_KEY"];
  Bun.env["SEAWEEDFS_SITES_ACCESS_KEY_ID"] = "test-key";
  Bun.env["SEAWEEDFS_SITES_SECRET_ACCESS_KEY"] = "test-secret";
  const requests: Request[] = [];
  let bucketExists = false;
  let guidesExist = false;
  try {
    globalThis.fetch = stubFetch((input) => {
      const request =
        input instanceof Request ? input : new Request(String(input));
      requests.push(request);
      const bucket =
        new URL(request.url).pathname.replace(/\/$/, "") === "/glitter-boys";
      const guide = new URL(request.url).hostname === "glitter-boys.com";
      return new Response(null, {
        status: (bucket && bucketExists) || (guide && guidesExist) ? 200 : 404,
      });
    });
    await expect(publicationPreflight("0.1.7")).rejects.toThrow(
      "Could not access publication bucket: HTTP 404",
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("HEAD");
    requests.length = 0;
    bucketExists = true;
    await expect(publicationPreflight("0.1.7")).rejects.toThrow(
      "/docs/launcher/ returned HTTP 404",
    );
    expect(requests.map((request) => request.method)).toEqual(["HEAD", "GET"]);
    requests.length = 0;
    guidesExist = true;
    await expect(publicationPreflight("0.1.7")).resolves.toBeUndefined();
    expect(requests.map((request) => request.method)).toEqual([
      "HEAD",
      "GET",
      "GET",
      "GET",
      "HEAD",
      "HEAD",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, value] of [
      ["SEAWEEDFS_SITES_ACCESS_KEY_ID", originalKey],
      ["SEAWEEDFS_SITES_SECRET_ACCESS_KEY", originalSecret],
    ] as const) {
      if (value === undefined) Reflect.deleteProperty(Bun.env, name);
      else Bun.env[name] = value;
    }
  }
});

test("both native Help routes must be reachable before release", async () => {
  const originalFetch = globalThis.fetch;
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  let failingRoute: string | undefined;
  try {
    globalThis.fetch = stubFetch((input, init) => {
      const url = urlOf(input);
      requests.push({ url, init });
      return new Response(null, { status: url === failingRoute ? 404 : 200 });
    });
    await verifyHelpGuides();
    expect(requests.map(({ url }) => url)).toEqual([
      "https://glitter-boys.com/docs/launcher/",
      "https://glitter-boys.com/docs/",
    ]);
    expect(requests.every(({ init }) => init?.redirect === "error")).toBe(true);
    for (const url of requests.map((request) => request.url)) {
      failingRoute = url;
      await expect(verifyHelpGuides()).rejects.toThrow(
        `${url} returned HTTP 404`,
      );
    }
    globalThis.fetch = stubFetch(() => {
      throw new TypeError("DNS unavailable");
    });
    await expect(verifyHelpGuides()).rejects.toThrow("DNS unavailable");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
