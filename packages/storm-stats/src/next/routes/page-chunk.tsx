import type { ComponentType } from "react";
import type { RouteComponent } from "@tanstack/react-router";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";

/** Loads a page's code when it is first opened. */
export function pageChunk(
  id: string,
  load: () => Promise<ComponentType>,
): RouteComponent {
  const Page = queryComponent(`stats:${id}`, async () => ({
    default: await load(),
  }));
  return function PageRoute() {
    return <Page />;
  };
}
