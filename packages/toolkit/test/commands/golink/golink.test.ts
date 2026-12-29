import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const TOOLKIT_BIN = fileURLToPath(
  new URL("../../../src/index.ts", import.meta.url),
);

const DOCS_LINK = {
  short: "docs",
  targetUrl: "https://docs.sjer.red/",
  kind: "manual" as const,
  createdBy: "jerred@sjer.red",
  clicks: 12,
  lastClickedAt: "2026-12-26T12:00:00.000Z",
  updatedAt: "2026-12-26T11:55:00.000Z",
};

const HUB_LINK = {
  short: "hub",
  targetUrl: "https://hub.tailnet-1a49.ts.net/",
  kind: "ingress" as const,
  detail: "Kubernetes ingress",
};

const DIRECTORY = {
  viewer: { login: "jerred@sjer.red", displayName: "Jerred" },
  dynamicAliasesEnabled: true,
  writesEnabled: true,
  links: [DOCS_LINK, HUB_LINK],
  shortcuts: [
    {
      pattern: "gh/<repo>",
      exampleShort: "gh/monorepo",
      exampleTargetUrl: "https://github.com/shepherdjerred/monorepo",
      description: "GitHub repository",
    },
  ],
};

function trpcJson(
  body: unknown,
  err?: { status: number; code: string; message: string },
): Response {
  if (err === undefined) return Response.json({ result: { data: body } });
  return Response.json(
    {
      error: {
        code: -32_603,
        data: { code: err.code, httpStatus: err.status },
        message: err.message,
      },
    },
    { status: err.status },
  );
}

async function runCli(
  argv: readonly string[],
  origin?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const full = origin === undefined ? [...argv] : [...argv, "--url", origin];
  const child = Bun.spawn(["bun", TOOLKIT_BIN, "golink", ...full], {
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

async function withMockServer(
  handler: (req: Request) => Response | Promise<Response>,
  fn: (origin: string) => Promise<void>,
): Promise<void> {
  const srv = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  try {
    await fn(srv.url.origin);
  } finally {
    await srv.stop(true);
  }
}

describe("toolkit golink", () => {
  test("prints help for --help", async () => {
    const res = await runCli(["--help"]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("toolkit golink list");
    expect(res.stdout).toContain("toolkit golink upsert");
    expect(res.stdout).toContain("toolkit golink delete");
  });

  test("list filters by kind and query and formats JSON and text output", async () => {
    const paths: string[] = [];
    await withMockServer(
      (req) => {
        paths.push(new URL(req.url).pathname);
        return trpcJson(DIRECTORY);
      },
      async (origin) => {
        const asJson = await runCli(
          ["list", "--kind", "manual", "--q", "docs", "--json"],
          origin,
        );
        expect(asJson).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(asJson.stdout)).toEqual({
          ...DIRECTORY,
          links: [DOCS_LINK],
        });
        expect(paths[0]).toBe("/trpc/links.list");

        const asText = await runCli(["list"], origin);
        expect(asText.code).toBe(0);
        expect(asText.stdout).toContain(
          "go/docs -> https://docs.sjer.red/ [manual] clicks=12",
        );
        expect(asText.stdout).toContain(
          "go/hub -> https://hub.tailnet-1a49.ts.net/ [ingress]",
        );
      },
    );
  });

  test("get returns matching link and fails cleanly when missing", async () => {
    await withMockServer(
      () => trpcJson(DIRECTORY),
      async (origin) => {
        const asJson = await runCli(["get", "DOCS", "--json"], origin);
        expect(asJson).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(asJson.stdout)).toEqual(DOCS_LINK);

        const asText = await runCli(["get", "docs"], origin);
        expect(asText.code).toBe(0);
        expect(asText.stdout).toContain("go/docs -> https://docs.sjer.red/");
        expect(asText.stdout).toContain("createdBy=jerred@sjer.red");

        const missing = await runCli(["get", "nonexistent"], origin);
        expect(missing.code).toBe(1);
        expect(missing.stderr).toContain('Golink "nonexistent" not found.');
      },
    );
  });

  test("upsert and delete invoke tRPC mutations", async () => {
    const requests: { route: string; payload: unknown }[] = [];
    await withMockServer(
      async (req) => {
        const route = new URL(req.url).pathname;
        requests.push({ route, payload: await req.json() });
        if (route === "/trpc/links.upsert") return trpcJson(DOCS_LINK);
        if (route === "/trpc/links.delete") return trpcJson({ deleted: true });
        return trpcJson(null, {
          status: 404,
          code: "NOT_FOUND",
          message: "Unknown route",
        });
      },
      async (origin) => {
        const upserted = await runCli(
          ["upsert", "docs", "https://docs.sjer.red/", "--json"],
          origin,
        );
        expect(upserted).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(upserted.stdout)).toEqual(DOCS_LINK);

        const deleted = await runCli(["delete", "DOCS"], origin);
        expect(deleted.code).toBe(0);
        expect(deleted.stdout).toContain("Deleted go/docs");

        expect(requests).toEqual([
          {
            route: "/trpc/links.upsert",
            payload: { short: "docs", targetUrl: "https://docs.sjer.red/" },
          },
          { route: "/trpc/links.delete", payload: { short: "docs" } },
        ]);
      },
    );
  });

  test("surfaces 403 error when writes are disabled", async () => {
    await withMockServer(
      () =>
        trpcJson(null, {
          status: 403,
          code: "FORBIDDEN",
          message: "Golink writes are currently disabled.",
        }),
      async (origin) => {
        const res = await runCli(["delete", "docs"], origin);
        expect(res.code).toBe(1);
        expect(res.stderr).toContain("Golink API returned 403");
      },
    );
  });

  test("rejects unknown subcommands", async () => {
    const res = await runCli(["bogus"]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("Unknown golink subcommand: bogus");
  });
});
