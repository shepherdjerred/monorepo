import type {
  initStaticBrowserErrors,
  reportUncaughtBrowserError,
} from "./browser.ts";
import { reportStaticErrorsWithLoader } from "./browser-on-demand-loader.ts";

type Reporter = {
  readonly initStaticBrowserErrors: typeof initStaticBrowserErrors;
  readonly reportUncaughtBrowserError: typeof reportUncaughtBrowserError;
};

/**
 * Reporting for a page that is mostly text. It listens at once, but downloads
 * the reporter (about 30 kB compressed) only when something fails, so other
 * visits pay for this module alone.
 */
export function reportStaticErrorsOnDemand(
  options: Parameters<typeof initStaticBrowserErrors>[0],
  load: () => Promise<Reporter> = () => import("./browser.ts"),
): void {
  reportStaticErrorsWithLoader(options, load);
}
