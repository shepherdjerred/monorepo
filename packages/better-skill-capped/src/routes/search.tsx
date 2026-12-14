import { createRoute, stripSearchParams } from "@tanstack/react-router";
import type { SearchSchemaInput } from "@tanstack/react-router";
import { SearchPage } from "#src/components/search/search-page";
import {
  SEARCH_DEFAULTS,
  parseSearchParams,
  type SearchParamsInput,
} from "#src/search/search-params";
import { rootRoute } from "./root.tsx";

export const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  // The SearchSchemaInput brand tells the router that links may omit search
  // params entirely (they all have defaults).
  validateSearch: (input: SearchParamsInput & SearchSchemaInput) =>
    parseSearchParams(input),
  search: {
    middlewares: [stripSearchParams(SEARCH_DEFAULTS)],
  },
  component: SearchPage,
});
