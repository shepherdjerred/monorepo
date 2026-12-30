import { initTRPC, TRPCError, type TRPC_ERROR_CODE_KEY } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { vi } from "vitest";
import { z } from "zod";

/** One procedure call the page made: its path and its input. */
export type FlagsCall = { readonly path: string; readonly input: unknown };

/**
 * Answers a call with the procedure's result, a promise of it, or a thrown
 * `TRPCError` (see `refuse`).
 */
export type FlagsHandler = (call: FlagsCall) => unknown;

const t = initTRPC.create({ allowOutsideOfServer: true });

/**
 * A stand-in server with the management API's procedure paths, each handing
 * its call to `handler`. The page's real tRPC client talks to it over the
 * real wire format (batching, error shapes, HTTP statuses).
 */
function fakeRouter(handler: FlagsHandler) {
  const query = (path: string) =>
    t.procedure
      .input(z.unknown())
      .query(({ input }) => handler({ path, input }));
  const mutation = (path: string) =>
    t.procedure
      .input(z.unknown())
      .mutation(({ input }) => handler({ path, input }));
  return t.router({
    deployments: t.router({
      list: query("deployments.list"),
      get: query("deployments.get"),
      metadata: query("deployments.metadata"),
      applyFlags: mutation("deployments.applyFlags"),
      createMissing: mutation("deployments.createMissing"),
      retire: mutation("deployments.retire"),
    }),
    flags: t.router({
      get: query("flags.get"),
      history: query("flags.history"),
      mentions: query("flags.mentions"),
    }),
    diff: query("diff"),
    usage: query("usage"),
    archive: query("archive"),
    exceptions: query("exceptions"),
  });
}

/** Serves the page's `/trpc` calls from `handler` through a stubbed `fetch`. */
export function stubFlagsApi(handler: FlagsHandler): void {
  const router = fakeRouter(handler);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
    fetchRequestHandler({
      endpoint: "/trpc",
      req: new Request(
        new URL(
          input instanceof Request ? input.url : String(input),
          "http://flags.test",
        ),
        init,
      ),
      router,
      createContext: () => ({}),
    }),
  );
}

/** Refuses a call the way the server does (`NOT_FOUND` is a 404, and so on). */
export function refuse(code: TRPC_ERROR_CODE_KEY, message: string): never {
  throw new TRPCError({ code, message });
}

const CallInputSchema = z
  .object({
    deployment: z.string().optional(),
    key: z.string().optional(),
    cursor: z.number().nullish(),
  })
  .loose();

/**
 * A call as one readable line: the path, then the deployment, the key and the
 * history cursor it names, e.g. `deployments.get scout/prod` or
 * `flags.history delivery/prod budget before=7`.
 */
export function describeCall(call: FlagsCall): string {
  const input = CallInputSchema.safeParse(call.input).data;
  return [
    call.path,
    input?.deployment,
    input?.key,
    input?.cursor === undefined || input.cursor === null
      ? undefined
      : `before=${String(input.cursor)}`,
  ]
    .filter((part) => part !== undefined)
    .join(" ");
}

/** The deployment a call names, or a test failure. */
export function deploymentOf(call: FlagsCall): string {
  const deployment = CallInputSchema.safeParse(call.input).data?.deployment;
  if (deployment === undefined) {
    throw new Error(`${call.path} named no deployment`);
  }
  return deployment;
}
