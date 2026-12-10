import type { Page, Request, Route } from "@playwright/test";
import { z } from "zod";

/**
 * The browser reads and writes through tRPC (`/trpc/<a>,<b>?batch=1`), so a
 * spec watches or answers one procedure inside a batch rather than a REST URL.
 */

/** One procedure call inside a tRPC HTTP request. */
export type TrpcCall = { readonly path: string; readonly input: unknown };

const BatchInputSchema = z.record(z.string(), z.unknown());

/** The procedure calls a browser request carries, in batch order. */
export function trpcCalls(request: Request): TrpcCall[] {
  const url = new URL(request.url());
  if (!url.pathname.startsWith("/trpc/")) return [];
  const paths = decodeURIComponent(url.pathname.slice("/trpc/".length)).split(
    ",",
  );
  const raw =
    request.method() === "GET"
      ? url.searchParams.get("input")
      : request.postData();
  const parsed: unknown = raw === null ? undefined : JSON.parse(raw);
  if (url.searchParams.get("batch") !== "1")
    return paths.map((path) => ({ path, input: parsed }));
  const inputs = parsed === undefined ? {} : BatchInputSchema.parse(parsed);
  return paths.map((path, index) => ({ path, input: inputs[String(index)] }));
}

/** Whether a request calls `path`. */
export function callsProcedure(request: Request, path: string) {
  return trpcCalls(request).some((call) => call.path === path);
}

/** The input of the first call to `path` the page sends from now on. */
export async function nextCall(page: Page, path: string): Promise<unknown> {
  const request = await page.waitForRequest((sent) =>
    callsProcedure(sent, path),
  );
  return trpcCalls(request).find((call) => call.path === path)?.input;
}

/** A refusal as REST stated it: status, Delivery's code and its message. */
export type Refusal = {
  readonly status: number;
  readonly code: string;
  readonly message: string;
};

/** What a fixture answers one call with. */
export type Answer =
  | { readonly data: unknown }
  | { readonly error: Refusal }
  /** Let the server answer, or `transform` what it answered. */
  | { readonly real: true; readonly transform?: (data: unknown) => unknown }
  /** Fail the whole request at the network, as a dropped connection would. */
  | "abort";

const TRPC_CODES: Record<number, { key: string; number: number }> = {
  400: { key: "BAD_REQUEST", number: -32_600 },
  401: { key: "UNAUTHORIZED", number: -32_001 },
  403: { key: "FORBIDDEN", number: -32_003 },
  404: { key: "NOT_FOUND", number: -32_004 },
  409: { key: "CONFLICT", number: -32_009 },
  500: { key: "INTERNAL_SERVER_ERROR", number: -32_603 },
  503: { key: "SERVICE_UNAVAILABLE", number: -32_603 },
};

function errorEnvelope(refusal: Refusal, path: string) {
  const code = TRPC_CODES[refusal.status];
  if (code === undefined)
    throw new Error(`No tRPC code for HTTP ${String(refusal.status)}`);
  return {
    error: {
      message: refusal.message,
      code: code.number,
      data: {
        code: code.key,
        httpStatus: refusal.status,
        path,
        deliveryCode: refusal.code,
      },
    },
  };
}

const RealBatchSchema = z.array(z.unknown());
const ResultEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});

type Fixture = (input: unknown) => Answer | Promise<Answer>;

/** Each page's fixtures by procedure, newest last; one route serves them all. */
const fixtures = new WeakMap<Page, Map<string, Fixture[]>>();

function answerFor(page: Page, call: TrpcCall): Answer | Promise<Answer> {
  const fixture = fixtures.get(page)?.get(call.path)?.at(-1);
  return fixture === undefined ? { real: true } : fixture(call.input);
}

async function serve(page: Page, route: Route) {
  const request = route.request();
  const calls = trpcCalls(request);
  const answers = await Promise.all(
    calls.map((call) => Promise.resolve(answerFor(page, call))),
  );
  if (answers.includes("abort")) {
    await route.abort("failed");
    return;
  }
  if (
    answers.every(
      (entry) =>
        entry !== "abort" && "real" in entry && entry.transform === undefined,
    )
  ) {
    await route.fallback();
    return;
  }
  const batched = new URL(request.url()).searchParams.get("batch") === "1";
  let real: unknown[] = [];
  if (answers.some((entry) => entry !== "abort" && "real" in entry)) {
    const response = await route.fetch();
    const body: unknown = await response.json();
    real = batched ? RealBatchSchema.parse(body) : [body];
  }
  const envelopes = answers.map((entry, index) => {
    const call = calls[index];
    if (entry === "abort" || call === undefined)
      throw new Error("unreachable: an aborted call ends the request");
    if ("data" in entry) return { result: { data: entry.data } };
    if ("error" in entry) return errorEnvelope(entry.error, call.path);
    const served = real[index];
    if (entry.transform === undefined) return served;
    const parsed = ResultEnvelopeSchema.safeParse(served);
    return parsed.success
      ? { result: { data: entry.transform(parsed.data.result.data) } }
      : served;
  });
  const statuses = answers.map((entry) =>
    entry !== "abort" && "error" in entry ? entry.error.status : 200,
  );
  const [first = 200] = statuses;
  await route.fulfill({
    status: statuses.every((status) => status === first) ? first : 207,
    json: batched ? envelopes : envelopes[0],
  });
}

/**
 * Answer every call to `path` with `answer(input)`; other calls in the same
 * batch get their own fixture's answer or reach the server. The newest
 * fixture for a procedure wins. Returns the function that removes it.
 */
export async function routeProcedure(
  page: Page,
  path: string,
  answer: Fixture,
): Promise<() => Promise<void>> {
  let byPath = fixtures.get(page);
  if (byPath === undefined) {
    byPath = new Map();
    fixtures.set(page, byPath);
    await page.route(
      (url) => url.pathname.startsWith("/trpc/"),
      (route) => serve(page, route),
    );
  }
  const list = byPath.get(path) ?? [];
  list.push(answer);
  byPath.set(path, list);
  return () => {
    list.splice(list.indexOf(answer), 1);
    return Promise.resolve();
  };
}

/** The data of the next successful answer to `path` the page receives. */
export async function nextResult(page: Page, path: string): Promise<unknown> {
  const response = await page.waitForResponse((received) =>
    callsProcedure(received.request(), path),
  );
  const request = response.request();
  const index = trpcCalls(request).findIndex((call) => call.path === path);
  const body: unknown = await response.json();
  const envelope =
    new URL(request.url()).searchParams.get("batch") === "1"
      ? RealBatchSchema.parse(body)[index]
      : body;
  return ResultEnvelopeSchema.parse(envelope).result.data;
}
