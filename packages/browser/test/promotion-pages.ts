import type { BrowserContext, Route } from "patchright-core";
import type {
  BrowserEngineAdapter,
  PersistentLaunchOptions,
} from "#engine/adapter.ts";
import { ChromiumAdapter } from "#engine/chromium.ts";

/**
 * Local pages for the checks promotion depends on. They are served at an
 * origin that does not exist, because local origins are trusted and skip the
 * untrusted-content rules.
 */
export const ORIGIN = "https://fixture.example";

const PAGES: Readonly<Record<string, string>> = {
  "/controls": "<title>Controls</title><button>Plain</button>",
  "/next": "<title>Next</title><h1>Next</h1>",
  "/login": `<title>Login</title><input id="user"><script>document.cookie='session=kept; max-age=86400; path=/'</script>`,
};

async function servePage(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  const page = url.origin === ORIGIN ? PAGES[url.pathname] : undefined;
  if (page === undefined) {
    await route.fulfill({ status: 404, body: "not a fixture" });
    return;
  }
  await route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<!doctype html>${page}`,
  });
}

async function withPages(
  pending: Promise<BrowserContext>,
): Promise<BrowserContext> {
  const context = await pending;
  await context.route("**/*", servePage);
  return context;
}

/** Real Chromium whose network answers only from the pages above. */
export function promotionPagesAdapter(): BrowserEngineAdapter {
  const chromium = new ChromiumAdapter();
  const launch = chromium.launchPersistentContext;
  return Object.assign(chromium, {
    launchPersistentContext: (options: PersistentLaunchOptions) =>
      withPages(launch(options)),
  });
}
