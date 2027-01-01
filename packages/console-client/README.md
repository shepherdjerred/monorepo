# @shepherdjerred/console-client

The browser half of the console kit: one TanStack Query set-up, the tRPC
bindings, and the TanStack Router adapters for console-ui. Its server half is
[`@shepherdjerred/console-server`](../console-server/).

It is a separate workspace, not a subpath of the server kit, so a Vite bundle
can never resolve Hono, prom-client or OpenTelemetry through it: the isolated
linker only lets this package reach the browser libraries it declares.

## Data

```tsx
import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
  createConsoleTRPCReact,
} from "@shepherdjerred/console-client";
import type { AppRouter } from "#shared/trpc-contract.ts";

export const { TRPCProvider, useTRPC } = createConsoleTRPCReact<AppRouter>();

const queryClient = createConsoleQueryClient();
const trpcClient = createConsoleTRPCClient<AppRouter>(); // "/trpc"

<QueryClientProvider client={queryClient}>
  <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
    <RouterProvider router={router} />
  </TRPCProvider>
</QueryClientProvider>;
```

- Query defaults (`CONSOLE_QUERY_DEFAULTS`): `retry: 1` (a blip is retried
  once, an outage shows at once), `staleTime: 15_000` (returning within 15
  seconds reuses data), `refetchOnWindowFocus: true`.
- `createConsoleQueryClient` reports a query or mutation that still fails after
  its retries to Errors, once per key and page load. A refusal (4xx), a
  cancelled request and an offline reader are not reported. Pass `onQueryError`
  as the second argument to act on a failed query as well.
- The tRPC client batches queries and mutations over HTTP and streams
  subscriptions over SSE (`httpSubscriptionLink`), split on the operation type.
- Components use `useTRPC()` with TanStack Query:
  `useQuery(trpc.items.list.queryOptions())`,
  `useMutation(trpc.items.add.mutationOptions())`, and invalidate with
  `trpc.items.list.queryKey()`.
- `trpcErrorCode(error)` is a failed call's tRPC code (`NOT_FOUND`,
  `CONFLICT`, …); `trpcErrorMessage(error, fallback)` is what to show the
  reader: the server's Zod issues when it refused the input, otherwise its
  message.

## Error reporting

Call `initConsoleBrowserErrors` from its own module and import that module
first in `main.tsx`, so a failure while the other modules load is reported:

```tsx
// report-errors.ts
import { initConsoleBrowserErrors } from "@shepherdjerred/console-client/error-reporting";

initConsoleBrowserErrors({
  service: "mail",
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"], // set by the Dockerfile
  hostname: location.hostname,
});
```

For a console served by `console-server`, import `consolePageRelease` from the
same module and pass `release: consolePageRelease(import.meta.env.PROD)` instead.
Put `<meta name="console-release" content="__CONSOLE_RELEASE__" />` in the
head of `index.html`. Set `VERSION` in the runtime image and leave it out of
the Vite build. The page then identifies the serving release even when a
later image reuses the same JavaScript. Vite development skips this lookup.

The initializer also handles a page left open across a deploy, whose chunks no longer exist:
the page is reported and reloads, once per release and tab. A page with text in
a text area is never reloaded.

## Router

- `consoleRouterLink(options?)` is a console-ui `renderLink`: it renders
  TanStack Router's `<Link>`, so the active route's link gets
  `aria-current="page"` (no `active` class). `exact` and `includeSearch`
  narrow what counts as active. The props are console-ui's `RenderLinkProps`,
  declared structurally.
- `RouterLink` is a client-side link to an href built as a string, query
  string and fragment included (`/alerts?q=disk`). Only a link to exactly the
  current page is marked `aria-current="page"`; a link that stays on the
  current path keeps the scroll position. `state` sets the destination's
  history state. `routerHrefLink` is the same link as a console-ui
  `renderLink` (back links, route tabs, button links).
- `focusOnNavigate(router, targets?)`, called once where the router is
  created, moves focus to `#main-heading` (or the first of `targets` the page
  has) after every navigation that changed the path, never on first load, and
  retries a frame later if the element was replaced (Delivery's behaviour).
  When the heading is not there yet (a lazily loaded page, a title drawn once
  its query answers), it is focused when it mounts, unless the reader moved
  focus first. Pass a function to choose targets per navigation. It is not a
  hook because the repository's lint forbids `useEffect`.
- `zodSearch({ key: schema, … })` is a route's `validateSearch`: every key is
  optional, a value that fails its schema is dropped and the rest kept, unknown
  keys are stripped. Every key of the shape is present in the result
  (`undefined` when absent or invalid), because the router spreads a route's
  validated search over the raw one and would otherwise let an invalid raw
  value through to `useSearch()`. `lenient(schema)` is the per-field form.
- `useRouteSearch(validate)` reads the current URL's search through the
  validator its route declares (a `zodSearch`), typed, without registering the
  route tree globally; a hook deep in a page (a chart range, a tab) validates
  just its own keys the same way. `useSearchUpdate()` writes a patch of keys
  (`undefined` removes one) on the current page, keeping the other keys, the
  path and the scroll position; `{ replace: true }` replaces the history entry.
- `searchText` is the schema for free text in a search parameter: the
  router's decoder turns `?q=1234` into a number, and `searchText` gives back
  the string `"1234"`. Charts and CI cache also set
  `parseSearch: parseSearchWith((value) => value)` so no JSON parsing runs on
  top and every value reaches the schema as typed.

## Tests

`@shepherdjerred/console-client/testing`:

- `TestRouter` (`url`, default `/`) wraps children in a memory-history router,
  for a test that composes its own providers.
- `renderWithRouter(node, { url?, queryClient? })` renders static markup inside
  a memory-history router (and a `QueryClientProvider`), so components with
  router links or queries render in Vitest without a browser.
- `createTestQueryClient()` is the console defaults without retries.
- `withTRPCProviders({ queryClient, trpcClient, TRPCProvider })` is a
  `mountRouter` wrapper with TanStack Query and the app's tRPC context.
- `mountRouter(router, wrap?)` renders a whole app's router into the DOM (a
  jsdom test) behind the providers `wrap` adds and waits for its first
  navigation, so route components, search validation and not-found pages run
  as in the browser. It returns the container and `unmount`.

## Vite

`@shepherdjerred/console-client/vite`:

- `createConsoleViteConfig(options)` returns the shared operator-console Vite
  configuration (`@vitejs/plugin-react`, `dist/client` output with sourcemaps,
  and a `127.0.0.1` dev server with optional `apiPort`/`apiTarget` +
  `proxyRoutes` or custom `proxy`). Kept on a dedicated subpath so `vite` and
  `@vitejs/plugin-react` never enter browser runtime bundles.
