import { expect, test } from "vitest";
import { LEGACY_THEME_KEY, migrateLegacyTheme } from "./theme.ts";

function memory(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

test("carries the old preference to the shared key and removes the old one", () => {
  const storage = memory({ [LEGACY_THEME_KEY]: "dark" });
  migrateLegacyTheme(storage);
  expect(Object.fromEntries(storage.data)).toEqual({ "ops-theme": "dark" });
});

test("keeps the shared preference when both exist", () => {
  const storage = memory({ [LEGACY_THEME_KEY]: "dark", "ops-theme": "light" });
  migrateLegacyTheme(storage);
  expect(Object.fromEntries(storage.data)).toEqual({ "ops-theme": "light" });
});

test("leaves storage alone when there is no old preference", () => {
  const storage = memory({});
  migrateLegacyTheme(storage);
  expect(storage.data.size).toBe(0);
});
