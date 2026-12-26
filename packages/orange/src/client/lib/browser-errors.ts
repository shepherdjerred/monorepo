type Report = (error: unknown) => void;

const early: unknown[] = [];
let report: Report = (error) => {
  console.error(error);
  early.push(error);
};

function onError(event: ErrorEvent): void {
  early.push(event.error);
}

function onRejection(event: PromiseRejectionEvent): void {
  early.push(event.reason);
}

async function loadReporter(): Promise<void> {
  const { initStaticBrowserErrors, reportCaughtBrowserError } =
    await import("@shepherdjerred/bugsink-config/browser");
  initStaticBrowserErrors({
    dsn: "https://6a2c436f2c506818562018770a51fb47@logging.sjer.red/49",
    service: "orange",
    hostname: location.hostname,
    allowedHosts: ["orange.sjer.red", "orange.tailnet-1a49.ts.net"],
    production: import.meta.env.PROD,
    release: import.meta.env["VITE_RELEASE"],
  });
  globalThis.removeEventListener("error", onError);
  globalThis.removeEventListener("unhandledrejection", onRejection);
  report = reportCaughtBrowserError;
  for (const error of early.splice(0)) report(error);
}

/** React boundaries consume errors, so they are passed on here. */
export function reportCaughtError(error: unknown): void {
  report(error);
}

/** Loads the reporter after the page, and keeps errors from before that. */
export function startErrorReporting(): void {
  globalThis.addEventListener("error", onError);
  globalThis.addEventListener("unhandledrejection", onRejection);
  globalThis.addEventListener("load", () => void loadReporter(), {
    once: true,
  });
}
