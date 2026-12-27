import type {
  initStaticBrowserErrors,
  reportUncaughtBrowserError,
} from "./browser.ts";

type Reporter = {
  readonly initStaticBrowserErrors: typeof initStaticBrowserErrors;
  readonly reportUncaughtBrowserError: typeof reportUncaughtBrowserError;
};

const MAX_EARLY_ERRORS = 20;

/**
 * Reporting for a page that is mostly text, using an explicit loader for a
 * separate reporter bundle. Use this when the site's bundler cannot split out
 * dynamic imports on its own, so the default `./browser.ts` import is never
 * bundled into the entry chunk.
 */
export function reportStaticErrorsWithLoader(
  options: Parameters<typeof initStaticBrowserErrors>[0],
  load: () => Promise<Reporter>,
): void {
  if (!options.production || !options.allowedHosts.includes(options.hostname))
    return;
  const early: unknown[] = [];
  let loading = false;

  async function start(): Promise<void> {
    try {
      const reporter = await load();
      globalThis.removeEventListener("error", onError);
      globalThis.removeEventListener("unhandledrejection", onRejection);
      reporter.initStaticBrowserErrors(options);
      for (const error of early.splice(0))
        reporter.reportUncaughtBrowserError(error);
    } catch (error) {
      // A content blocker or a deploy can take the reporter away. The page
      // does not depend on it, and the next failure tries again.
      loading = false;
      console.warn("Error reporting is unavailable", error);
    }
  }

  function keep(error: unknown): void {
    // Browsers hide the error of a script from another origin.
    if (error === undefined || error === null) return;
    if (early.length < MAX_EARLY_ERRORS) early.push(error);
    if (loading) return;
    loading = true;
    void start();
  }
  function onError(event: ErrorEvent): void {
    keep(event.error);
  }
  function onRejection(event: PromiseRejectionEvent): void {
    keep(event.reason);
  }
  globalThis.addEventListener("error", onError);
  globalThis.addEventListener("unhandledrejection", onRejection);
}
