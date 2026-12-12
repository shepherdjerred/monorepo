import * as Sentry from "@sentry/browser";
import { bugsinkBrowserOptions } from "@shepherdjerred/bugsink-config";
import { sanitizeBrowserError } from "@shepherdjerred/bugsink-config/browser";

/** Public client identifiers for the Errors projects used by hosted consoles. */
const projects = {
  tracker: ["5ea9915ab9634c00974ab227acc47c7e", 18],
  hub: ["2a8abe289fff4fe183bb9c642f9f12fd", 40],
  golink: ["baf62c99f1654ba0a602031b354ca4d3", 19],
  charts: ["fab44c6c7b5346f1af1ef2cd88f2a612", 42],
  "ci-cache": ["405c4ee6931441198ca0044e5fa076d8", 43],
  flags: ["17e7d46b1f724a7797dd3f2f4bb12353", 26],
  analytics: ["8c0c295663c742dea50ac3311b5a9517", 27],
  experiments: ["eecf81cb169b4d2b8bc000d1fa211a44", 28],
  mail: ["d6331ba09fdc4cbaaa14f88f1ce7c8f9", 29],
  agents: ["8f7335cd64e1416bbdfdc2ec6fa1b671", 30],
} as const;

/** Only production builds send browser errors; tests and development stay local. */
export function initConsoleBrowserErrors(options: {
  readonly service: keyof typeof projects;
  readonly production: boolean;
  readonly release: unknown;
  readonly hostname: string;
}): void {
  if (
    !options.production ||
    options.hostname !==
      `${options.service === "golink" ? "go" : options.service}.tailnet-1a49.ts.net`
  )
    return;
  const [key, id] = projects[options.service];
  Sentry.init({
    ...bugsinkBrowserOptions({
      dsn: `https://${key}@logging.sjer.red/${String(id)}`,
      environment: "production",
      release: options.release,
    }),
    initialScope: { tags: { service: options.service, surface: "browser" } },
    beforeSend(event) {
      return sanitizeBrowserError(event, options.service);
    },
  });
}

/** React boundaries consume caught errors, so pass them to the SDK explicitly. */
export function reportCaughtConsoleError(error: unknown): void {
  Sentry.captureException(error);
  console.error(error);
}
