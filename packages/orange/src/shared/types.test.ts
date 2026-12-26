import { expect, test } from "vitest";
import {
  AccountPreferencesPatchSchema,
  AccountPreferencesSchema,
} from "./types.ts";

test("saving one preference leaves the others alone", () => {
  expect(AccountPreferencesPatchSchema.parse({ colorMode: "dark" })).toEqual({
    colorMode: "dark",
  });
  expect(AccountPreferencesSchema.parse({ defaultHome: "chrono" })).toEqual({
    defaultHome: "chrono",
    chronoFilter: "all",
    palette: "classic",
    colorMode: "system",
    showKnownUsers: true,
    archiveProvider: "archive-today",
    xMirrorPreference: "original",
    dimMutedSubmissions: true,
    openExternalInNewTab: false,
  });
});
