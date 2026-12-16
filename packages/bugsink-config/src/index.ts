import type { DataCollection, Integration } from "@sentry/core";

/**
 * Combine application identity with the shared browser privacy policy.
 * `attachStacktrace` is false, the SDK v10 default, so `captureMessage`
 * reports a plain message rather than a synthetic exception.
 * `sendClientReports` is false and `BrowserSession` is filtered out because
 * Bugsink/Errors only ingests error events, not client reports or sessions.
 */
export function errorsBrowserOptions({
  dsn,
  environment,
  release,
}: {
  dsn: string;
  environment: string;
  release: unknown;
}): {
  dsn: string;
  environment: string;
  release: string | undefined;
  attachStacktrace: false;
  sendClientReports: false;
  dataCollection: DataCollection;
  integrations: (defaults: Integration[]) => Integration[];
} {
  return {
    dsn,
    environment,
    release: typeof release === "string" ? release : undefined,
    attachStacktrace: false,
    sendClientReports: false,
    dataCollection: errorsDataCollection(),
    integrations: (defaults: Integration[]) =>
      defaults.filter((integration) => integration.name !== "BrowserSession"),
  };
}

/** Preserve the SDK v10 privacy baseline when initializing a Sentry SDK v11 client. */
export function errorsDataCollection(): DataCollection {
  const deniedFields = ["forwarded", "-ip", "remote-", "via", "-user"];
  return {
    userInfo: false,
    cookies: false,
    httpHeaders: {
      request: { deny: [...deniedFields] },
      response: { deny: [...deniedFields] },
    },
    httpBodies: [],
    urlQueryParams: { deny: [...deniedFields] },
    genAI: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    graphQL: { document: false, variables: false },
  };
}

export const bugsinkBrowserOptions = errorsBrowserOptions;
export const bugsinkDataCollection = errorsDataCollection;
