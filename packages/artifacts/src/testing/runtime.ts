import { tmpdir } from "node:os";
import nodePath from "node:path";
import type {
  CatalogFile,
  CatalogVersion,
  ContentCatalog,
} from "#application/content-catalog.ts";
import { createChangeHub, type ChangeHub } from "#infrastructure/change-hub.ts";
import { behaviorConfig } from "#infrastructure/config.ts";
import { createDatabase, type Database } from "#infrastructure/database.ts";
import { createRuntime, type Runtime } from "#server/runtime.ts";
import {
  memoryObjectStore,
  type MemoryObjectStore,
} from "./memory-object-store.ts";

export const LOGIN = "operator@example.test";
export const APP_ORIGIN = "https://app.example.test";
export const CONTENT_ORIGIN = "https://content.example.test";
export const INTERNAL_HOST = "artifacts.artifacts.svc.cluster.local:7440";

/** A database URL nothing listens on: unit tests never reach a query. */
export const UNREACHABLE_DATABASE = "postgres://artifacts@127.0.0.1:1/none";

export type HostName = "app" | "content" | "internal";

export function hostHeader(host: HostName): string {
  return host === "app"
    ? new URL(APP_ORIGIN).host
    : host === "content"
      ? new URL(CONTENT_ORIGIN).host
      : INTERNAL_HOST;
}

export type CallInit = {
  method?: string;
  headers?: Record<string, string>;
  /** Defaults to the operator login; null sends none. */
  login?: string | null;
  body?: BodyInit;
};

export type TestRuntime = Runtime & {
  hub: ChangeHub;
  store: MemoryObjectStore;
  catalog: MemoryCatalog;
  call: (host: HostName, path: string, init?: CallInit) => Promise<Response>;
};

export type MemoryCatalog = ContentCatalog & {
  addVersion: (
    token: string,
    version: CatalogVersion,
    files: Record<string, CatalogFile>,
  ) => void;
  removeToken: (token: string) => void;
};

export function memoryCatalog(): MemoryCatalog {
  const versions = new Map<string, CatalogVersion>();
  const files = new Map<string, CatalogFile>();
  return {
    findVersion: (token) => Promise.resolve(versions.get(token) ?? null),
    findFile: (versionId, path) =>
      Promise.resolve(files.get(`${versionId}\0${path}`) ?? null),
    addVersion(token, version, entries) {
      versions.set(token, version);
      for (const [path, file] of Object.entries(entries))
        files.set(`${version.versionId}\0${path}`, file);
    },
    removeToken: (token) => {
      versions.delete(token);
    },
  };
}

export type TestRuntimeOptions = {
  db?: Database;
  /** Connect the LISTEN hub to this database and serve content from it. */
  databaseUrl?: string;
  flagValues?: Record<string, unknown>;
  clientRoot?: string;
  heartbeatMs?: number;
  logins?: string;
  assistantToken?: string;
};

/** A client build of one `index.html`, so a test never needs the Vite build. */
async function stubClient(): Promise<string> {
  const root = nodePath.join(
    tmpdir(),
    `artifacts-client-${crypto.randomUUID()}`,
  );
  await Bun.write(
    nodePath.join(root, "index.html"),
    '<!doctype html><title>Artifacts</title><div id="root"></div>',
    { createPath: true },
  );
  return root;
}

/** The whole service over in-memory ports; a real database is optional. */
export async function createTestRuntime(
  options: TestRuntimeOptions = {},
): Promise<TestRuntime> {
  const store = memoryObjectStore();
  const memory = memoryCatalog();
  const db = options.db ?? createDatabase(UNREACHABLE_DATABASE);
  const settings = behaviorConfig("test", {
    flagValues: options.flagValues ?? {},
    environment: { ARTIFACTS_OPERATOR_LOGINS: options.logins ?? LOGIN },
  });
  const hub = createChangeHub(options.databaseUrl ?? UNREACHABLE_DATABASE);
  const runtime = await createRuntime({
    db,
    store,
    settings,
    hub,
    appOrigin: APP_ORIGIN,
    contentOrigin: CONTENT_ORIGIN,
    assistantToken: options.assistantToken,
    ...(options.databaseUrl === undefined ? { catalog: memory } : {}),
    clientRoot: options.clientRoot ?? (await stubClient()),
    ...(options.heartbeatMs === undefined
      ? {}
      : { heartbeatMs: options.heartbeatMs }),
  });
  const call = async (host: HostName, path: string, init: CallInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", hostHeader(host));
    const login = init.login === undefined ? LOGIN : init.login;
    if (login !== null) headers.set("Tailscale-User-Login", login);
    const origin = host === "app" ? APP_ORIGIN : CONTENT_ORIGIN;
    return runtime.fetch(
      new Request(`${origin}${path}`, {
        method: init.method ?? "GET",
        headers,
        ...(init.body === undefined ? {} : { body: init.body }),
      }),
    );
  };
  return { ...runtime, hub, store, catalog: memory, call };
}
