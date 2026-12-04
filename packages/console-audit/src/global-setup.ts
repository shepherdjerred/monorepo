/**
 * Starts every console's fixture server behind the framing proxy, hands the
 * browser tests their origins and pages, and on teardown stops them and
 * writes the contact sheet from the screenshots the tests saved.
 */
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import axe from "axe-core";
import type { TestProject } from "vitest/node";
import { writeContactSheet } from "./contact-sheet.ts";
import { startProxy, type AuditProxy } from "./proxy.ts";
import { CONSOLES } from "./consoles.ts";
import { REPOSITORY_ROOT, SERVERS, type Upstream } from "./servers.ts";
import type { AuditTarget } from "./views.ts";

/**
 * Where screenshots, reports, server logs and the contact sheet go. It stays
 * inside the package: the browser saves screenshots through the Vite server,
 * which only writes under the project root.
 */
const OUTPUT = path.resolve(import.meta.dirname, "../.vitest/console-audit");

/** The audit loads built clients; a missing build is a broken prerequisite. */
async function missingBuilds(): Promise<string[]> {
  const missing: string[] = [];
  for (const server of SERVERS) {
    const index = path.join(
      REPOSITORY_ROOT,
      server.directory,
      "dist/client/index.html",
    );
    if (!(await Bun.file(index).exists())) missing.push(index);
  }
  return missing;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default async function setup(
  project: TestProject,
): Promise<() => Promise<void>> {
  const output = OUTPUT;
  await rm(output, { recursive: true, force: true });
  const logs = path.join(output, "logs");
  await mkdir(logs, { recursive: true });

  const missing = await missingBuilds();
  if (missing.length > 0) {
    throw new Error(
      `Build the consoles first (\`bunx turbo run test:browser --filter=@shepherdjerred/console-audit\` does): missing ${missing.join(", ")}`,
    );
  }

  const started = await Promise.allSettled(
    SERVERS.map((server) => server.start(logs)),
  );
  const upstreams = new Map<string, Upstream | Error>();
  for (const [index, server] of SERVERS.entries()) {
    const result = started[index];
    if (result === undefined) continue;
    upstreams.set(
      server.id,
      result.status === "fulfilled"
        ? result.value
        : new Error(`${server.id}: ${message(result.reason)}`),
    );
  }

  const proxies: AuditProxy[] = [];
  const targets: AuditTarget[] = CONSOLES.map((spec) => {
    const upstream = upstreams.get(spec.server);
    if (upstream === undefined || upstream instanceof Error) {
      return {
        id: spec.id,
        name: spec.name,
        error: upstream?.message ?? `no server ${spec.server}`,
      };
    }
    try {
      const views = spec.views(upstream);
      const proxy = startProxy(upstream.origin, axe.source, upstream.headers);
      proxies.push(proxy);
      return { id: spec.id, name: spec.name, origin: proxy.origin, views };
    } catch (error) {
      return { id: spec.id, name: spec.name, error: message(error) };
    }
  });

  project.provide("consoleAuditTargets", targets);
  project.provide("consoleAuditOutput", output);

  return async () => {
    await Promise.all(proxies.map((proxy) => proxy.stop()));
    await Promise.all(
      [...upstreams.values()].map((upstream) =>
        upstream instanceof Error ? Promise.resolve() : upstream.stop(),
      ),
    );
    const sheet = await writeContactSheet(output, targets);
    console.warn(`console audit contact sheet: ${sheet}`);
  };
}
