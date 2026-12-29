import { StrictMode, useSyncExternalStore } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/layout.css";
import "./styles/views.css";
import "./styles/filters.css";
import "./styles/comments.css";
import {
  sanitizeTimeZone,
  TIMEZONE_COOKIE_NAME,
} from "@shepherdjerred/orange/shared/timezone.ts";
import { HnApp } from "./app.tsx";
import { startAppEvents } from "./lib/app-events.ts";
import {
  reportCaughtError,
  startErrorReporting,
} from "./lib/browser-errors.ts";
import { readEmbeddedData } from "./lib/embedded-data.ts";
import { setSsrClock, setSsrTimeZone } from "./lib/time.ts";
import { createHnQueryClient, createHnTrpcClient } from "./lib/trpc.ts";
import { createHnRouter } from "./router.tsx";

startErrorReporting();

// After a deploy, an open tab asks for page scripts that no longer exist.
globalThis.addEventListener("vite:preloadError", () => {
  const drafts = [...document.querySelectorAll("textarea")];
  // Failing this early means that reloading has not helped.
  if (performance.now() < 10_000) return;
  if (drafts.every(({ value }) => value === "")) location.reload();
});

const rootElement = document.querySelector("#root");
if (rootElement === null) {
  throw new Error("Missing #root mount element");
}

const queryClient = createHnQueryClient();
const trpcClient = createHnTrpcClient();
const services = {
  queryClient,
  trpcClient,
  router: createHnRouter({ queryClient, trpcClient }),
};
startAppEvents(services);
readEmbeddedData(queryClient);

function subscribeHydrationRelease(): () => void {
  // Defer releasing the SSR clock and timezone pins to a fresh macrotask so
  // React 19 finishes hydrating nested routes (such as /chrono) before
  // switching to the browser's live clock and timezone.
  const timer = setTimeout(() => {
    setSsrClock(undefined);
    setSsrTimeZone(undefined);
  }, 0);
  return () => {
    clearTimeout(timer);
  };
}

function getHydrationSnapshot(): null {
  return null;
}

function ClientApp() {
  useSyncExternalStore(
    subscribeHydrationRelease,
    getHydrationSnapshot,
    getHydrationSnapshot,
  );
  return <HnApp services={services} />;
}

const app = (
  <StrictMode>
    <ClientApp />
  </StrictMode>
);

if (rootElement.hasChildNodes()) {
  // Match the server's pre-loaded router state (and skip TanStack Router's
  // CSR-only Suspense wrapper) before hydrating so React sees the exact same tree.
  services.router.ssr = { manifest: undefined };
  await services.router.load();
  hydrateRoot(rootElement, app, {
    onCaughtError: reportCaughtError,
  });
} else {
  setSsrClock(undefined);
  setSsrTimeZone(undefined);
  createRoot(rootElement, {
    onCaughtError: reportCaughtError,
  }).render(app);
}

// Persist the browser's IANA timezone so future SSR requests for /chrono match.
if ("cookieStore" in globalThis) {
  const detectedTz = sanitizeTimeZone(
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  if (detectedTz !== "UTC") {
    void globalThis.cookieStore.set({
      name: TIMEZONE_COOKIE_NAME,
      value: encodeURIComponent(detectedTz),
      path: "/",
      expires: Date.now() + 365 * 86_400_000,
      sameSite: "lax",
    });
  }
}
