import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";

export type RecordedPinterestCall = {
  readonly url: string;
  readonly method: string;
  readonly body: string | undefined;
};

export function makePinterestTestFetch(
  responses: readonly (() => Response)[],
): {
  fetchImpl: Fetch;
  calls: RecordedPinterestCall[];
} {
  const calls: RecordedPinterestCall[] = [];
  const fetchImpl: Fetch = (input, init) => {
    const index = calls.length;
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const responder = responses[index];
    if (responder === undefined) {
      throw new Error(`Unexpected fetch call #${String(index + 1)}`);
    }
    return Promise.resolve(responder());
  };
  return { fetchImpl, calls };
}
