import { SQL } from "bun";
import type { MergeServerOptions } from "@shepherdjerred/merge/hub-server";
import { migrateMerge } from "@shepherdjerred/merge/migrate";
import { createEmptyTestDatabase } from "@shepherdjerred/test-postgres";
import { Hono } from "hono";
import { createMergeServerModule } from "#modules/merge/server.ts";
import { mountModules } from "#server/platform/module";

export const MERGE_BASE_PATH = "/api/merge/v1";
export const MERGE_INTERNAL_PATH = "/api/merge/internal/v1";
export const MERGE_OPERATOR_HEADERS = { origin: "http://localhost" };

export async function createMergeTestDb() {
  const handle = await createEmptyTestDatabase({
    prefix: "delivery",
    kind: "test",
  });
  const sql = new SQL(handle.url);
  await migrateMerge(sql);
  return { handle, sql };
}

export function mountMergeTestApp(
  options: Omit<MergeServerOptions, "verifyOperator">,
) {
  const app = new Hono();
  const module = createMergeServerModule({
    ...options,
    verifyOperator: (request) =>
      Promise.resolve(
        request.headers.get("origin") === MERGE_OPERATOR_HEADERS.origin
          ? { login: "operator" }
          : { status: 403, error: "Denied" },
      ),
  });
  mountModules(app, [module]);
  const post = (
    path: string,
    data: unknown,
    headers: Record<string, string> = MERGE_OPERATOR_HEADERS,
  ) =>
    app.request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(data),
    });
  return { app, module, post };
}
