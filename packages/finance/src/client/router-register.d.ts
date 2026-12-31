import type { router } from "./router.tsx";

declare module "@tanstack/react-router" {
  // TanStack Router discovers the route tree through declaration merging,
  // which only works with an interface — a type alias cannot merge.
  interface Register {
    router: typeof router;
  }
  interface HistoryState {
    /** The sheet was opened from the page behind it, so back closes it. */
    openedDetail?: boolean;
  }
}
