import { describe, expect, test } from "vitest";
import {
  createThemeStore,
  migrateLegacyTheme,
  nextThemePreference,
  parseThemePreference,
  THEME_STORAGE_KEY,
  type ThemeEnvironment,
} from "@shepherdjerred/console-ui/theme.ts";
import { tokens } from "@shepherdjerred/console-ui/tokens.ts";

type Fake = {
  environment: ThemeEnvironment;
  stored: Map<string, string>;
  dataset: Record<string, string | undefined>;
  setSystemDark: (dark: boolean) => void;
  emitStorage: (key: string | null, value: string | null) => void;
};

function fakeEnvironment(
  options: { stored?: Record<string, string>; broken?: boolean } = {},
): Fake {
  const stored = new Map(Object.entries(options.stored ?? {}));
  const dataset: Record<string, string | undefined> = {};
  const changeListeners: (() => void)[] = [];
  const storageListeners: ((
    key: string | null,
    value: string | null,
  ) => void)[] = [];
  const darkQuery = {
    matches: false,
    addEventListener: (_type: string, listener: () => void) => {
      changeListeners.push(listener);
    },
  };
  const environment: ThemeEnvironment = {
    storage: () => {
      if (options.broken === true) throw new Error("SecurityError");
      return {
        getItem: (key) => stored.get(key) ?? null,
        setItem: (key, value) => {
          stored.set(key, value);
        },
        removeItem: (key) => {
          stored.delete(key);
        },
      };
    },
    darkQuery,
    root: { dataset },
    onStorage: (listener) => {
      storageListeners.push(listener);
    },
  };
  return {
    environment,
    stored,
    dataset,
    setSystemDark: (dark) => {
      darkQuery.matches = dark;
      for (const listener of changeListeners) listener();
    },
    emitStorage: (key, value) => {
      for (const listener of storageListeners) listener(key, value);
    },
  };
}

describe("parseThemePreference", () => {
  test.each([
    ["light", "light"],
    ["dark", "dark"],
    ["system", "system"],
    [null, "system"],
    ["", "system"],
    ["Dark", "system"],
  ] as const)("%s → %s", (input, expected) => {
    expect(parseThemePreference(input)).toBe(expected);
  });
});

test("the cycle runs system → light → dark → system", () => {
  expect(nextThemePreference("system")).toBe("light");
  expect(nextThemePreference("light")).toBe("dark");
  expect(nextThemePreference("dark")).toBe("system");
});

describe("createThemeStore", () => {
  test("keeps browser chrome in the selected palette across theme changes", () => {
    const fake = fakeEnvironment();
    fake.dataset["palette"] = "violet";
    const metas = ["light", "dark"].map((scheme) => ({
      media: `(prefers-color-scheme: ${scheme})`,
      content: "",
    }));
    const store = createThemeStore(THEME_STORAGE_KEY, {
      ...fake.environment,
      themeColorMetas: () => metas,
    });
    const colors = () => metas.map(({ content }) => content);
    expect(colors()).toEqual(["#f8f8fa", "#17171a"]);
    store.setThemePreference("dark");
    expect(colors()).toEqual(["#17171a", "#17171a"]);
    store.setThemePreference("system");
    expect(colors()).toEqual(["#f8f8fa", "#17171a"]);
  });

  test("applies a stored preference to html[data-theme] on creation", () => {
    const fake = fakeEnvironment({ stored: { "ops-theme": "dark" } });
    const store = createThemeStore("ops-theme", fake.environment);
    expect(store.getPreference()).toBe("dark");
    expect(fake.dataset["theme"]).toBe("dark");
  });

  test("system leaves data-theme unset and follows the OS", () => {
    const fake = fakeEnvironment();
    const store = createThemeStore("ops-theme", fake.environment);
    let notified = 0;
    store.subscribe(() => {
      notified += 1;
    });
    expect(fake.dataset["theme"]).toBeUndefined();
    expect(store.getResolvedTheme()).toBe("light");
    fake.setSystemDark(true);
    expect(store.getResolvedTheme()).toBe("dark");
    expect(notified).toBe(1);
  });

  test("persists an explicit choice and forgets it on system", () => {
    const fake = fakeEnvironment();
    const store = createThemeStore("ops-theme", fake.environment);
    store.setThemePreference("light");
    expect(fake.stored.get("ops-theme")).toBe("light");
    expect(fake.dataset["theme"]).toBe("light");
    store.setThemePreference("system");
    expect(fake.stored.has("ops-theme")).toBe(false);
    expect(fake.dataset["theme"]).toBeUndefined();
  });

  test("tolerates unavailable storage", () => {
    const fake = fakeEnvironment({ broken: true });
    const store = createThemeStore("ops-theme", fake.environment);
    expect(store.getPreference()).toBe("system");
    store.setThemePreference("dark");
    expect(store.getPreference()).toBe("dark");
    expect(fake.dataset["theme"]).toBe("dark");
  });

  test("follows a change made in another tab, ignoring other keys", () => {
    const fake = fakeEnvironment();
    const store = createThemeStore("ops-theme", fake.environment);
    fake.emitStorage("other", "dark");
    expect(store.getPreference()).toBe("system");
    fake.emitStorage("ops-theme", "dark");
    expect(store.getPreference()).toBe("dark");
    expect(fake.dataset["theme"]).toBe("dark");
  });

  test("defaults to the shared key and works without a DOM", () => {
    const store = createThemeStore();
    expect(store.getPreference()).toBe("system");
    store.setThemePreference("dark");
    expect(store.getResolvedTheme()).toBe("dark");
  });

  test("keeps theme-color metas equal to the bg token on screen", () => {
    const fake = fakeEnvironment();
    const metas = [
      { content: "", media: "(prefers-color-scheme: light)" },
      { content: "", media: "(prefers-color-scheme: dark)" },
    ];
    const store = createThemeStore(THEME_STORAGE_KEY, {
      ...fake.environment,
      themeColorMetas: () => metas,
    });
    expect(metas.map((meta) => meta.content)).toEqual([
      tokens.light.bg,
      tokens.dark.bg,
    ]);
    store.setThemePreference("dark");
    expect(metas.map((meta) => meta.content)).toEqual([
      tokens.dark.bg,
      tokens.dark.bg,
    ]);
    store.setThemePreference("light");
    expect(metas.map((meta) => meta.content)).toEqual([
      tokens.light.bg,
      tokens.light.bg,
    ]);
  });
});

function memoryStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe("migrateLegacyTheme", () => {
  const LEGACY = "app.theme";
  test("carries the old preference to the shared key and removes the old one", () => {
    const storage = memoryStorage({ [LEGACY]: "dark" });
    migrateLegacyTheme(LEGACY, storage);
    expect(Object.fromEntries(storage.data)).toEqual({
      [THEME_STORAGE_KEY]: "dark",
    });
  });

  test("keeps the shared preference when both exist", () => {
    const storage = memoryStorage({
      [LEGACY]: "dark",
      [THEME_STORAGE_KEY]: "light",
    });
    migrateLegacyTheme(LEGACY, storage);
    expect(Object.fromEntries(storage.data)).toEqual({
      [THEME_STORAGE_KEY]: "light",
    });
  });

  test("leaves storage alone when there is no old preference", () => {
    const storage = memoryStorage({});
    migrateLegacyTheme(LEGACY, storage);
    expect(storage.data.size).toBe(0);
  });
});
