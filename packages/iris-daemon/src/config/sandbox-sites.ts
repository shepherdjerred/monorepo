/**
 * Tailnet sites that a sandboxed command may reach directly, as `host:port`.
 * Publishing to Artifacts has to run in the sandbox, so that it can only read
 * files the sandbox can.
 */
export const SANDBOX_TAILNET_SITES: ReadonlySet<string> = new Set([
  "artifacts.tailnet-1a49.ts.net:443",
]);
