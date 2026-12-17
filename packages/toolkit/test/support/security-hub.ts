/**
 * Hub's security module served for real over HTTP (`/api/security/trpc` plus
 * the REST/SSE routes) using the package's in-memory fixture server.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
import {
  createSecurityFixtureHubServer,
  type SecurityHubServer,
} from "@shepherdjerred/security/hub-server";

export type SecurityHub = {
  readonly url: string;
  readonly module: SecurityHubServer;
  readonly stop: () => Promise<void>;
};

export async function serveSecurityHub(
  options: {
    clock?: () => Date;
    port?: number;
  } = {},
): Promise<SecurityHub> {
  const module = await createSecurityFixtureHubServer(
    options.clock === undefined ? {} : { clock: options.clock },
  );
  const app = new Hono();
  app.all("/api/security/trpc/*", (context) =>
    fetchRequestHandler({
      endpoint: "/api/security/trpc",
      req: context.req.raw,
      router: module.trpc.router,
      createContext: ({ req }) => module.trpc.createContext(req),
    }),
  );
  const routes = new Hono();
  module.register(routes);
  app.route("/api/security", routes);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: options.port ?? 0,
    fetch: app.fetch,
  });
  return {
    url: server.url.toString().replace(/\/$/u, ""),
    module,
    stop: async () => {
      await server.stop(true);
    },
  };
}

export async function runGit(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...Bun.env,
      GIT_AUTHOR_NAME: "Security Tester",
      GIT_AUTHOR_EMAIL: "tester@example.com",
      GIT_COMMITTER_NAME: "Security Tester",
      GIT_COMMITTER_EMAIL: "tester@example.com",
    },
    windowsHide: true,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${String(code)}): ${stderr}`,
    );
  }
  return stdout.trim();
}

export type TempGitRepo = {
  readonly repoDir: string;
  readonly headSha: string;
  readonly cleanup: () => Promise<void>;
};

export async function createTempGitRepo(
  prefix: string,
  initialFiles: Record<string, string>,
  message = "initial",
): Promise<TempGitRepo> {
  const repoDir = await mkdtemp(path.join(os.tmpdir(), prefix));
  const cleanup = () => rm(repoDir, { recursive: true, force: true });
  try {
    await runGit(repoDir, ["init"]);
    for (const [relativePath, content] of Object.entries(initialFiles)) {
      const fullPath = path.join(repoDir, relativePath);
      await mkdir(path.dirname(fullPath), { recursive: true });
      await writeFile(fullPath, content);
    }
    await runGit(repoDir, ["add", "."]);
    await runGit(repoDir, ["commit", "-m", message]);
    const headSha = await runGit(repoDir, ["rev-parse", "HEAD"]);
    return { repoDir, headSha, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
