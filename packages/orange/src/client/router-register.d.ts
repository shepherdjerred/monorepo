import type { createHnRouter } from "./router.tsx";

declare module "@tanstack/react-router" {
  // TanStack Router discovers the route tree through declaration merging,
  // which only works with an interface — a type alias cannot merge.
  interface Register {
    router: ReturnType<typeof createHnRouter>;
  }
}
