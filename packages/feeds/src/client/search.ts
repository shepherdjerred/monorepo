import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { z } from "zod";

/** Search parameters for standard entry list routes (`?q=`). */
export const entriesSearch = zodSearch({
  q: searchText,
});

/** Search parameters for category routes (`?view=unread|all&q=`). */
export const categorySearch = zodSearch({
  q: searchText,
  view: z.enum(["unread", "all"]),
});
