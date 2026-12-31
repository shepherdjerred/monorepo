import { describe, expect, test } from "vitest";
import {
  DEFAULT_SCOUT_THEME_PREFERENCE,
  readScoutThemePreference,
  readScoutThemePreferenceOrDefault,
  resolveScoutMode,
  resolveScoutTheme,
  scoutThemeCanvas,
  SCOUT_THEME_STORAGE_KEY,
} from "./theme.ts";

class MemoryStorage implements Storage {
  readonly values = new Map<string, string>();
  get length(): number {
    return this.values.size;
  }
  clear(): void {
    this.values.clear();
  }
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe("Scout theme preference", () => {
  test("defaults new visitors to Modern with system appearance", () => {
    expect(readScoutThemePreference(new MemoryStorage())).toEqual(
      DEFAULT_SCOUT_THEME_PREFERENCE,
    );
  });

  test("reads a persisted canonical preference", () => {
    const storage = new MemoryStorage();
    storage.setItem(
      SCOUT_THEME_STORAGE_KEY,
      JSON.stringify({ version: 1, skin: "classic", mode: "dark" }),
    );
    expect(readScoutThemePreference(storage)).toEqual({
      version: 1,
      skin: "classic",
      mode: "dark",
    });
  });

  test("falls back to default when stored preference JSON is malformed", () => {
    const storage = new MemoryStorage();
    storage.setItem(SCOUT_THEME_STORAGE_KEY, "{not-json");
    expect(readScoutThemePreference(storage)).toEqual(
      DEFAULT_SCOUT_THEME_PREFERENCE,
    );
  });

  test("resolves system changes without changing the stored preference", () => {
    expect(resolveScoutMode("system", true)).toBe("dark");
    expect(resolveScoutMode("system", false)).toBe("light");
    expect(
      resolveScoutTheme({ version: 1, skin: "classic", mode: "system" }, true),
    ).toBe("classic-dark");
  });

  test("maps each resolved theme to its canvas token", () => {
    expect(scoutThemeCanvas("modern-light")).toBe("#F0E6D2");
    expect(scoutThemeCanvas("modern-dark")).toBe("#010A13");
    expect(scoutThemeCanvas("classic-light")).toBe("#E5D5A0");
    expect(scoutThemeCanvas("classic-dark")).toBe("#050D17");
  });

  test("uses Modern/System in memory when browser storage is unavailable", () => {
    const unavailable = new MemoryStorage();
    unavailable.getItem = () => {
      throw new DOMException("Storage is unavailable", "SecurityError");
    };
    expect(readScoutThemePreferenceOrDefault(unavailable)).toEqual(
      DEFAULT_SCOUT_THEME_PREFERENCE,
    );
  });
});
