import { ORIGINAL_ERRORS_FETCH } from "./test-env.ts";

/** One procedure call the client sent, decoded from tRPC's batch wire format. */
export type RecordedCall = {
  readonly url: string;
  readonly method: string;
  readonly procedure: string;
  readonly input: unknown;
  readonly headers: Headers;
};

/** A tRPC error the mock answers with, as the errors console would. */
export class TrpcFailure extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, httpStatus: number, message: string) {
    super(message);
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/** Returns the procedure's data (or a promise of it), or throws a `TrpcFailure`. */
export type ProcedureHandler = (call: RecordedCall) => unknown;

function batchInputs(url: URL, method: string, body: string | null): unknown[] {
  const raw =
    method === "GET" ? url.searchParams.get("input") : (body ?? undefined);
  const parsed: unknown =
    raw === null || raw === undefined ? {} : JSON.parse(raw);
  return Object.values(
    typeof parsed === "object" && parsed !== null ? parsed : {},
  );
}

/**
 * Replaces `fetch` with the errors console's `/trpc` endpoint: each procedure
 * in a batch is answered by `handle(call)`; a thrown `TrpcFailure` becomes a
 * tRPC error with its status.
 */
export function installErrorsTrpcMock(
  handle: ProcedureHandler,
): RecordedCall[] {
  const recorded: RecordedCall[] = [];
  const fetchMock: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const href =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const url = new URL(href);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : null;
      const procedures = url.pathname.replace(/^.*\/trpc\//u, "").split(",");
      const inputs = batchInputs(url, method, body);
      let status = 200;
      const results = await Promise.all(
        procedures.map(async (procedure, index) => {
          const call: RecordedCall = {
            url: href,
            method,
            procedure,
            input: inputs[index],
            headers: new Headers(init?.headers),
          };
          recorded.push(call);
          try {
            return { result: { data: await handle(call) } };
          } catch (error) {
            if (!(error instanceof TrpcFailure)) throw error;
            status = error.httpStatus;
            return {
              error: {
                message: error.message,
                code: -32_000,
                data: { code: error.code, httpStatus: error.httpStatus },
              },
            };
          }
        }),
      );
      return Response.json(results, { status });
    },
    { preconnect: ORIGINAL_ERRORS_FETCH.preconnect },
  );
  globalThis.fetch = fetchMock;
  return recorded;
}

/** Answers each procedure from a table; an unknown one is `NOT_FOUND`. */
export function procedureTable(
  table: Readonly<Record<string, ProcedureHandler>>,
): ProcedureHandler {
  return (call) => {
    const handler = table[call.procedure];
    if (handler === undefined) {
      throw new TrpcFailure("NOT_FOUND", 404, `No procedure ${call.procedure}`);
    }
    return handler(call);
  };
}
