import { RouterContextProvider, type LoaderFunctionArgs } from "react-router";

/** The arguments React Router hands a loader for `url` matched by `pattern`. */
export function loaderArgs(
  pattern: string,
  url: string,
  params: Record<string, string>,
): LoaderFunctionArgs {
  return {
    request: new Request(url),
    url: new URL(url),
    pattern,
    params,
    context: new RouterContextProvider(),
  };
}

/** The serialised query each `queryClient.query` call was made with. */
export function prefetchedKeys(spy: {
  mock: { calls: unknown[][] };
}): string[] {
  return spy.mock.calls.map((call) => JSON.stringify(call[0]));
}
