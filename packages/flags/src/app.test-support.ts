import { createFlagsServer, type FlagsAppDependencies } from "./app.ts";

/**
 * The management listener without a socket. `peerAddress` stands in for the
 * TCP peer `Bun.serve` reports, which the kit reads from the request's
 * bindings.
 */
export function createFlagsApp(
  dependencies: FlagsAppDependencies & {
    readonly peerAddress?: (request: Request) => string | null;
  },
) {
  const { peerAddress, ...server } = dependencies;
  const { app } = createFlagsServer(server);
  return {
    request: async (input: string, init?: RequestInit): Promise<Response> => {
      const request = new Request(new URL(input, "http://flags.test"), init);
      return app.request(request, undefined, {
        peerAddress: peerAddress?.(request) ?? null,
      });
    },
  };
}
