import { FlagsProvider } from "@shepherdjerred/feature-flags/providers/flags.ts";

export function createToggleableFlagProvider(key: string): {
  readonly provider: FlagsProvider;
  disconnect: () => void;
  publish: (value: unknown) => void;
} {
  let online = true;
  let revision = 1;
  let value: unknown = true;
  return {
    provider: new FlagsProvider({
      url: "http://flags.invalid:8080",
      deployment: "media/prod",
      pollIntervalSeconds: 300,
      fetcher: () => {
        if (!online) return Promise.reject(new Error("offline"));
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          headers: { get: () => null },
          json: () =>
            Promise.resolve({
              deployment: "media/prod",
              revision,
              flags: [{ type: "boolean", key, default: value, rollouts: [] }],
            }),
        });
      },
    }),
    disconnect: () => {
      online = false;
    },
    publish: (next) => {
      online = true;
      revision++;
      value = next;
    },
  };
}
