import { expect, test, onTestFinished, vi } from "vitest";
import {
  ensureDockerHubAccess,
  ensurePrivateDockerHubRepositories,
} from "./dockerhub-access.ts";
import { TransientError } from "../../../scripts/lib/transient-error.ts";

const digest = `sha256:${"a".repeat(64)}`;
const noWait = { attempts: 1, sleeper: async () => 0 };
const isToken = (url: string | URL) =>
  new URL(url).hostname === "auth.docker.io";

const publisher = {
  DOCKERHUB_USERNAME: "shepherdjerred",
  DOCKERHUB_PUBLISH_TOKEN: "publisher-fixture",
};

test("checks exact private repository metadata with one publisher exchange", async () => {
  const calls: string[] = [];
  await ensurePrivateDockerHubRepositories(
    ["artifacts", "macos-cross-compiler", "streambot"],
    publisher,
    async (url, options) => {
      const { hostname, pathname } = new URL(url);
      expect(hostname).toBe("hub.docker.com");
      expect(options?.redirect).toBe("error");
      calls.push(pathname);
      if (pathname === "/v2/auth/token") {
        expect(options?.method).toBe("POST");
        expect(options?.body).toBe(
          JSON.stringify({
            identifier: "shepherdjerred",
            secret: "publisher-fixture",
          }),
        );
        return Response.json({ access_token: "publisher-access-fixture" });
      }
      expect(new Headers(options?.headers).get("authorization")).toBe(
        "Bearer publisher-access-fixture",
      );
      return Response.json({
        namespace: "shepherdjerred",
        name: pathname.split("/").at(-1),
        is_private: true,
      });
    },
  );
  expect(calls).toEqual([
    "/v2/auth/token",
    "/v2/namespaces/shepherdjerred/repositories/artifacts",
    "/v2/namespaces/shepherdjerred/repositories/streambot",
  ]);
});

test.each([
  ["missing", () => new Response(null, { status: 404 })],
  [
    "public",
    () =>
      Response.json({
        namespace: "shepherdjerred",
        name: "artifacts",
        is_private: false,
      }),
  ],
  [
    "different",
    () =>
      Response.json({
        namespace: "shepherdjerred",
        name: "streambot",
        is_private: true,
      }),
  ],
])("refuses to push to a %s private repository", async (_reason, response) => {
  await expect(
    ensurePrivateDockerHubRepositories(
      ["artifacts"],
      publisher,
      async (_url, options) =>
        options?.method === "POST"
          ? Response.json({ access_token: "publisher-access-fixture" })
          : response(),
    ),
  ).rejects.toThrow("shepherdjerred/artifacts is not confirmed private");
});

function stubReadDelays() {
  const pause = vi.spyOn(Bun, "sleep").mockResolvedValue(undefined);
  onTestFinished(() => pause.mockRestore());
  return pause;
}

const exchange = () =>
  Response.json({ access_token: "publisher-access-fixture" });

test("retries just the private repository read after a transport error and a gateway failure", async () => {
  const pause = stubReadDelays();
  const calls: string[] = [];
  await ensurePrivateDockerHubRepositories(
    ["artifacts"],
    publisher,
    async (url, init) => {
      calls.push(new URL(url).pathname);
      if (init?.method === "POST") return exchange();
      if (calls.length === 2)
        throw Object.assign(new Error("connection interrupted"), {
          code: "ConnectionClosed",
        });
      if (calls.length === 3) return new Response(null, { status: 502 });
      return Response.json({
        namespace: "shepherdjerred",
        name: "artifacts",
        is_private: true,
      });
    },
  );
  const path = "/v2/namespaces/shepherdjerred/repositories/artifacts";
  expect(calls).toEqual(["/v2/auth/token", path, path, path]);
  expect(pause.mock.calls).toEqual([[1000], [2000]]);
});

test.each([
  [401, false],
  [403, false],
  [429, false],
  [503, true],
] as const)(
  "stops private metadata retries on status %i (Retry-After %s)",
  async (status, wait) => {
    const pause = stubReadDelays();
    const read = vi.fn(
      async () =>
        new Response(null, {
          status,
          headers: wait ? { "Retry-After": "60" } : {},
        }),
    );
    await expect(
      ensurePrivateDockerHubRepositories(
        ["artifacts"],
        publisher,
        async (_url, init) => (init?.method === "POST" ? exchange() : read()),
      ),
    ).rejects.toThrow(`preflight returned HTTP ${String(status)}`);
    expect(read).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  },
);

test("keeps the private check mandatory after a temporary preflight failure", async () => {
  const pause = stubReadDelays();
  let calls = 0;
  await expect(
    ensurePrivateDockerHubRepositories(
      ["artifacts"],
      publisher,
      async (_url, init) => {
        if (init?.method === "POST") return exchange();
        calls += 1;
        if (calls === 1) return new Response(null, { status: 503 });
        return Response.json({
          namespace: "shepherdjerred",
          name: "artifacts",
          is_private: false,
        });
      },
    ),
  ).rejects.toThrow("is not confirmed private");
  expect(pause.mock.calls).toEqual([[1000]]);
});

test("never repeats publisher authentication or logs the underlying error", async () => {
  const pause = stubReadDelays();
  const login = vi.fn(async () => {
    throw Object.assign(new Error("private fixture"), { code: "Timeout" });
  });
  await expect(
    ensurePrivateDockerHubRepositories(["artifacts"], publisher, login),
  ).rejects.toThrow(/^Docker Hub repository preflight request failed$/u);
  expect(login).toHaveBeenCalledTimes(1);
  expect(pause).not.toHaveBeenCalled();
});

test("bounds private metadata retries and reports only the last status", async () => {
  const pause = stubReadDelays();
  let calls = 0;
  await expect(
    ensurePrivateDockerHubRepositories(
      ["artifacts"],
      publisher,
      async (_url, init) => {
        if (init?.method === "POST") return exchange();
        calls += 1;
        return new Response("private fixture", {
          status: calls < 3 ? 502 : 504,
        });
      },
    ),
  ).rejects.toThrow(/^Docker Hub repository preflight returned HTTP 504$/u);
  expect(calls).toBe(3);
  expect(pause.mock.calls).toEqual([[1000], [2000]]);
});

test("accepts a private image only when anonymous manifest access is denied", async () => {
  const requested: string[] = [];
  await ensureDockerHubAccess("streambot", digest, {
    ...noWait,
    fetcher: async (url, init) => {
      requested.push(String(url));
      if (isToken(url)) {
        expect(init?.headers).toBeUndefined();
        return Response.json({ token: "anonymous-fixture" });
      }
      return new Response(null, { status: 401 });
    },
  });
  expect(requested).toEqual([
    "https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Ashepherdjerred%2Fstreambot%3Apull",
    `https://registry-1.docker.io/v2/shepherdjerred/streambot/manifests/${digest}`,
  ]);
});

test("fails closed when a private image becomes public", async () => {
  await expect(
    ensureDockerHubAccess("streambot", digest, {
      ...noWait,
      fetcher: async (url) =>
        isToken(url)
          ? Response.json({ token: "anonymous-fixture" })
          : Response.json({}),
    }),
  ).rejects.toThrow(
    "Private Docker Hub image streambot is anonymously pullable",
  );
});

test.each([
  "macos-cross-compiler",
  "windows-cross-compiler",
  "windows-cross-compiler-winui",
])("requires public compiler %s to be anonymously readable", async (name) => {
  await ensureDockerHubAccess(name, digest, {
    ...noWait,
    fetcher: async (url) =>
      isToken(url)
        ? Response.json({ token: "anonymous-fixture" })
        : Response.json({}),
  });
  await expect(
    ensureDockerHubAccess(name, digest, {
      ...noWait,
      fetcher: async () => new Response(null, { status: 401 }),
    }),
  ).rejects.not.toBeInstanceOf(TransientError);
});

test("retries propagation failures for public manifests", async () => {
  let manifests = 0;
  let sleeps = 0;
  await ensureDockerHubAccess("windows-cross-compiler", digest, {
    attempts: 3,
    sleeper: async () => {
      sleeps += 1;
    },
    fetcher: async (url) => {
      if (isToken(url)) return Response.json({ token: "anonymous-fixture" });
      manifests += 1;
      return new Response(null, { status: manifests < 3 ? 404 : 200 });
    },
  });
  expect(manifests).toBe(3);
  expect(sleeps).toBe(2);
});

test.each([408, 429, 500, 503])(
  "preserves transient registry status %s",
  async (status) => {
    await expect(
      ensureDockerHubAccess("streambot", digest, {
        ...noWait,
        fetcher: async () => new Response(null, { status }),
      }),
    ).rejects.toBeInstanceOf(TransientError);
  },
);

test("does not include arbitrary transport diagnostics in errors", async () => {
  const failure: unknown = await ensureDockerHubAccess("streambot", digest, {
    ...noWait,
    fetcher: async () => {
      throw new Error("credential-bearing-fixture");
    },
  }).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(TransientError);
  expect(failure instanceof Error ? failure.message : "").not.toContain(
    "credential-bearing-fixture",
  );
});

test("rejects unknown repositories and malformed digests before sending requests", async () => {
  let requests = 0;
  const options = {
    ...noWait,
    fetcher: async () => {
      requests += 1;
      return Response.json({});
    },
  };
  await expect(
    ensureDockerHubAccess("unknown", digest, options),
  ).rejects.toThrow("Unregistered image");
  await expect(
    ensureDockerHubAccess("streambot", "latest", options),
  ).rejects.toThrow("Invalid image digest");
  expect(requests).toBe(0);
});

test.each([{}, { token: "" }])(
  "rejects an unusable anonymous token body",
  async (body) => {
    await expect(
      ensureDockerHubAccess("streambot", digest, {
        ...noWait,
        fetcher: async () => Response.json(body),
      }),
    ).rejects.toBeInstanceOf(TransientError);
  },
);

test("preserves an incomplete public manifest response as a transport failure", async () => {
  class TruncatedResponse extends Response {
    override arrayBuffer = async (): Promise<ArrayBuffer> => {
      throw new Error("stream closed");
    };
  }
  await expect(
    ensureDockerHubAccess("windows-cross-compiler", digest, {
      ...noWait,
      fetcher: async (url) =>
        isToken(url)
          ? Response.json({ token: "anonymous-fixture" })
          : new TruncatedResponse(null),
    }),
  ).rejects.toBeInstanceOf(TransientError);
});
