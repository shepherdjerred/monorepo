import { afterEach, describe, expect, it, vi } from "vitest";
import { themeCatalog } from "#src/catalog.ts";
import { applySurface, SurfaceSchema } from "#src/surface.ts";
import { startViewer } from "#src/viewer.ts";

class StubStyle {
  colorScheme = "";
  left = "";
  animationPlayState = "";
  readonly #properties = new Map<string, string>();

  setProperty(name: string, value: string): void {
    this.#properties.set(name, value);
  }

  getPropertyValue(name: string): string {
    return this.#properties.get(name) ?? "";
  }
}

const dataAttrSelectors: Readonly<Record<string, readonly [string, string]>> = {
  "[data-storm-logo]": ["stormLogo", "data-storm-logo"],
  "[data-storm-account]": ["stormAccount", "data-storm-account"],
  "[data-storm-preferences]": ["stormPreferences", "data-storm-preferences"],
  "[data-storm-status]": ["stormStatus", "data-storm-status"],
  "[data-storm-preferences-label]": [
    "stormPreferencesLabel",
    "data-storm-preferences-label",
  ],
  "[data-storm-appearance-option]": [
    "stormAppearanceOption",
    "data-storm-appearance-option",
  ],
  "[data-storm-copy]": ["stormCopy", "data-storm-copy"],
  "[data-storm-copy-status]": ["stormCopyStatus", "data-storm-copy-status"],
};

const simpleMatchers: Readonly<Record<string, (el: StubElement) => boolean>> = {
  "#storm-theme-root": (el) => el.id === "storm-theme-root",
  ".stormWelcome img": (el) =>
    el.tagName === "img" && el.parentElement?.className === "stormWelcome",
  'meta[name="theme-color"]': (el) =>
    el.tagName === "meta" && el.name === "theme-color",
  ".stormJoin": (el) => el.className.split(" ").includes("stormJoin"),
  select: (el) => el.tagName === "select",
  'input[name="storm_effects"]': (el) =>
    el.tagName === "input" && el.name === "storm_effects",
  'button[type="submit"]': (el) =>
    el.tagName === "button" && el.type === "submit",
};

class StubElement extends EventTarget {
  readonly tagName: string;
  id = "";
  className = "";
  name = "";
  content = "";
  src = "";
  alt = "";
  width = 0;
  height = 0;
  href = "";
  type = "";
  title = "";
  value = "";
  checked = false;
  disabled = false;
  textContent = "";
  readonly dataset: Record<string, string> = {};
  readonly style = new StubStyle();
  readonly attributes = new Map<string, string>();
  readonly children: StubElement[] = [];
  parentElement: StubElement | null = null;
  ownerDocument: StubDocument;

  constructor(tagName: string, ownerDocument: StubDocument) {
    super();
    this.tagName = tagName.toLowerCase();
    this.ownerDocument = ownerDocument;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getContext(): null {
    return null;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  append(...nodes: StubElement[]): void {
    for (const node of nodes) {
      node.remove();
      node.parentElement = this;
      this.children.push(node);
    }
  }

  prepend(...nodes: StubElement[]): void {
    for (const node of [...nodes].reverse()) {
      node.remove();
      node.parentElement = this;
      this.children.unshift(node);
    }
  }

  replaceChildren(...nodes: StubElement[]): void {
    for (const child of this.children) {
      child.parentElement = null;
    }
    this.children.length = 0;
    this.append(...nodes);
  }

  remove(): void {
    if (this.parentElement === null) return;
    const index = this.parentElement.children.indexOf(this);
    if (index !== -1) this.parentElement.children.splice(index, 1);
    this.parentElement = null;
  }

  matches(selector: string): boolean {
    const simple = simpleMatchers[selector];
    if (simple !== undefined) return simple(this);
    const dataAttr = dataAttrSelectors[selector];
    if (dataAttr !== undefined) {
      const [dataKey, attrName] = dataAttr;
      return dataKey in this.dataset || this.attributes.has(attrName);
    }
    return false;
  }

  closest(selector: string): StubElement | null {
    return this.matches(selector)
      ? this
      : (this.parentElement?.closest(selector) ?? null);
  }

  querySelectorAll(selector: string): StubElement[] {
    const matches: StubElement[] = [];
    const visit = (node: StubElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) matches.push(child);
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  querySelector(selector: string): StubElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class StubDocument extends EventTarget {
  readonly documentElement: StubElement;
  readonly head: StubElement;
  readonly body: StubElement;
  cookie = "";
  hidden = false;
  readyState = "complete";

  constructor() {
    super();
    this.documentElement = new StubElement("html", this);
    this.head = new StubElement("head", this);
    this.body = new StubElement("body", this);
    this.documentElement.append(this.head, this.body);
  }

  createElement(tagName: string): StubElement {
    return new StubElement(tagName, this);
  }

  querySelectorAll(selector: string): StubElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  querySelector(selector: string): StubElement | null {
    return this.documentElement.querySelector(selector);
  }
}

function installDom(options?: { dark?: boolean; reduced?: boolean }): {
  doc: StubDocument;
  copied: string[];
} {
  const doc = new StubDocument();
  const win = new EventTarget();
  const copied: string[] = [];
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("location", {
    href: "https://livemap.ts-mc.net/",
    protocol: "https:",
  });
  vi.stubGlobal("Element", StubElement);
  vi.stubGlobal("HTMLElement", StubElement);
  vi.stubGlobal("matchMedia", (query: string) => {
    const target = new EventTarget();
    const matches =
      query === "(prefers-color-scheme: dark)"
        ? (options?.dark ?? false)
        : query === "(prefers-reduced-motion: reduce)"
          ? (options?.reduced ?? false)
          : false;
    return Object.assign(target, { matches });
  });
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: (text: string) => {
        copied.push(text);
        return Promise.resolve();
      },
    },
  });
  return { doc, copied };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("livemap surface", () => {
  it("accepts livemap in SurfaceSchema alongside forum, docs, stats and account", () => {
    expect(SurfaceSchema.parse("forum")).toBe("forum");
    expect(SurfaceSchema.parse("docs")).toBe("docs");
    expect(SurfaceSchema.parse("stats")).toBe("stats");
    expect(SurfaceSchema.parse("livemap")).toBe("livemap");
    expect(SurfaceSchema.parse("account")).toBe("account");
    expect(SurfaceSchema.safeParse("unknown").success).toBe(false);
  });

  it("applies site theme attributes, meta theme-color, logo, and palette tokens for livemap", () => {
    const { doc } = installDom();
    const logo = document.createElement("img");
    logo.dataset["stormLogo"] = "";
    document.body.append(logo);
    const theme = themeCatalog.themes.find((item) => item.id === "christmas");
    expect(theme).toBeDefined();
    if (theme === undefined) return;

    applySurface(
      theme,
      "dark",
      "livemap",
      new URL("https://ts-mc.net/styles/storm/"),
    );

    expect(doc.documentElement.dataset["stormSurface"]).toBe("livemap");
    expect(doc.documentElement.dataset["stormTheme"]).toBe("christmas");
    expect(doc.documentElement.dataset["stormMode"]).toBe("dark");
    expect(doc.documentElement.dataset["theme"]).toBe("dark");
    expect(doc.documentElement.style.colorScheme).toBe("dark");
    expect(
      doc.documentElement.style.getPropertyValue("--storm-content-bg"),
    ).toBe(theme.palettes.dark.contentBg);
    expect(doc.documentElement.style.getPropertyValue("--storm-accent")).toBe(
      theme.palettes.dark.accent,
    );
    const themeColor = doc.head.querySelector('meta[name="theme-color"]');
    expect(themeColor?.content).toBe(theme.palettes.dark.metaThemeColor);
    expect(logo.src).toBe(
      new URL(theme.logos.dark, "https://ts-mc.net/styles/storm/").href,
    );
  });

  it("has no livemap rules in site.css, which livemap does not load", async () => {
    const css = await Bun.file(
      new URL("../src/site.css", import.meta.url),
    ).text();
    expect(css).not.toContain('data-storm-surface="livemap"');
  });
});

describe("browser adapter on livemap", () => {
  it("does not throw when imported before #storm-theme-root is mounted", async () => {
    installDom();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {
      // suppress expected-empty console spy
    });
    vi.resetModules();
    const module = await import("#src/browser.ts");
    await Promise.resolve();
    expect(typeof module.startStormTheme).toBe("function");
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("suppresses falling particles when data-storm-effects='off' while syncing preferences and copy surface", async () => {
    const { doc, copied } = installDom({ dark: true });
    doc.cookie =
      "storm_local_preferences=" +
      encodeURIComponent(
        JSON.stringify({
          version: 1,
          appearance: "dark",
          theme: "christmas",
          effects: true,
        }),
      );

    const root = document.createElement("header");
    root.id = "storm-theme-root";
    root.dataset["stormSurface"] = "livemap";
    root.dataset["stormSync"] = "local";
    root.dataset["stormBase"] = "https://ts-mc.net/styles/storm/";
    root.dataset["stormEffects"] = "off";

    const logo = document.createElement("img");
    logo.dataset["stormLogo"] = "";
    root.append(logo);

    const form = document.createElement("form");
    form.dataset["stormPreferences"] = "";
    const effectsInput = document.createElement("input");
    effectsInput.name = "storm_effects";
    form.append(effectsInput);
    root.append(form);
    const label = document.createElement("span");
    label.dataset["stormPreferencesLabel"] = "";
    root.append(label);

    const join = document.createElement("div");
    join.className = "stormJoin";
    const copyButton = document.createElement("button");
    copyButton.dataset["stormCopy"] = "ts-mc.net";
    copyButton.dataset["stormEdition"] = "java";
    copyButton.dataset["stormField"] = "address";
    const copyStatus = document.createElement("span");
    copyStatus.dataset["stormCopyStatus"] = "";
    join.append(copyButton, copyStatus);
    root.append(join);
    document.body.append(root);

    vi.resetModules();
    const { startStormTheme } = await import("#src/browser.ts");
    await startStormTheme(root);

    const layers = doc.body.children.filter(
      (child) => child.className === "stormEffects",
    );
    expect(layers).toHaveLength(1);
    expect(layers[0]?.children).toHaveLength(0);
    expect(layers[0]?.dataset["stormEffectsActive"]).toBe("false");
    expect(effectsInput.checked).toBe(true);
    expect(label.textContent).toBe("The Storm · Dark · Christmas");
    expect(doc.documentElement.dataset["stormSurface"]).toBe("livemap");
    expect(doc.documentElement.dataset["stormTheme"]).toBe("christmas");

    const copiedEvents: unknown[] = [];
    document.addEventListener("storm:server-address-copied", (event) => {
      if (event instanceof CustomEvent) copiedEvents.push(event.detail);
    });
    const clickEvent = new Event("click");
    Object.defineProperty(clickEvent, "target", { value: copyButton });
    document.dispatchEvent(clickEvent);
    await Promise.resolve();
    await Promise.resolve();

    expect(copied).toEqual(["ts-mc.net"]);
    expect(copiedEvents).toEqual([
      { edition: "java", field: "address", surface: "livemap" },
    ]);
  });

  it("renders particles on a festival theme when data-storm-effects is not off", async () => {
    const { doc } = installDom({ dark: false });
    doc.cookie =
      "storm_local_preferences=" +
      encodeURIComponent(
        JSON.stringify({
          version: 1,
          appearance: "light",
          theme: "christmas",
          effects: true,
        }),
      );

    const root = document.createElement("header");
    root.dataset["stormSurface"] = "livemap";
    root.dataset["stormSync"] = "local";
    root.dataset["stormBase"] = "https://ts-mc.net/styles/storm/";
    document.body.append(root);

    vi.resetModules();
    const { startStormTheme } = await import("#src/browser.ts");
    await startStormTheme(root);

    const layer = doc.body.children.find(
      (child) => child.className === "stormEffects",
    );
    expect(layer?.dataset["stormEffect"]).toBe("snow");
    expect(layer?.dataset["stormEffectsActive"]).toBe("true");
  });

  it("syncs livemap with the forum API and dispatches storm:viewer-loaded", async () => {
    const { doc } = installDom();
    const viewerPayload = {
      viewer: {
        id: 42,
        username: "Jerred",
        avatar: "https://ts-mc.net/data/avatars/s/0/42.jpg",
        profile: "https://ts-mc.net/members/jerred.42/",
        alerts: 3,
        conversations: 1,
      },
      links: {
        login: "https://ts-mc.net/login/",
        register: null,
        account: "https://ts-mc.net/account/",
        "account/alerts": "https://ts-mc.net/account/alerts",
        conversations: "https://ts-mc.net/conversations/",
        logout: "https://ts-mc.net/logout/?t=abc",
      },
    };
    const fetchCalls: string[] = [];
    vi.stubGlobal("fetch", (input: URL | string) => {
      const url = typeof input === "string" ? input : input.href;
      fetchCalls.push(url);
      if (url.endsWith("/storm-theme/")) {
        return Promise.resolve(
          Response.json({ themeId: "halloween", revision: "r1" }),
        );
      }
      if (url.endsWith("/storm-theme/preferences")) {
        return Promise.resolve(
          Response.json({
            preferences: {
              version: 1,
              appearance: "dark",
              theme: "auto",
              effects: true,
            },
            csrf: "token-1",
          }),
        );
      }
      if (url.endsWith("/storm-theme/viewer")) {
        return Promise.resolve(Response.json(viewerPayload));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    });

    const viewerEvents: unknown[] = [];
    document.addEventListener("storm:viewer-loaded", (event) => {
      if (event instanceof CustomEvent) viewerEvents.push(event.detail);
    });

    const root = document.createElement("header");
    root.dataset["stormSurface"] = "livemap";
    root.dataset["stormSync"] = "forum";
    root.dataset["stormApi"] = "https://ts-mc.net/storm-theme/";
    root.dataset["stormBase"] = "https://ts-mc.net/styles/storm/";
    root.dataset["stormEffects"] = "off";
    const account = document.createElement("div");
    account.dataset["stormAccount"] = "";
    root.append(account);
    document.body.append(root);

    vi.resetModules();
    const { startStormTheme } = await import("#src/browser.ts");
    await startStormTheme(root);
    // Calling a second time on the same root is idempotent.
    await startStormTheme(root);
    await Promise.resolve();
    await Promise.resolve();

    expect(doc.documentElement.dataset["stormTheme"]).toBe("halloween");
    expect(doc.documentElement.dataset["stormMode"]).toBe("dark");
    expect(viewerEvents).toEqual([viewerPayload]);
    expect(fetchCalls.filter((url) => url.endsWith("/viewer"))).toHaveLength(1);
    const layer = doc.body.children.find(
      (child) => child.className === "stormEffects",
    );
    expect(layer?.children).toHaveLength(0);
  });
});

describe("viewer events", () => {
  it("dispatches storm:viewer-loaded for guest responses too", async () => {
    installDom();
    const guestPayload = {
      viewer: null,
      links: {
        login: "https://ts-mc.net/login/",
        register: "https://ts-mc.net/register/",
        account: "https://ts-mc.net/account/",
        "account/alerts": "https://ts-mc.net/account/alerts",
        conversations: "https://ts-mc.net/conversations/",
        logout: "https://ts-mc.net/logout/?t=abc",
      },
    };
    vi.stubGlobal("fetch", () => Promise.resolve(Response.json(guestPayload)));

    const root = document.createElement("header");
    const account = document.createElement("div");
    account.dataset["stormAccount"] = "";
    root.append(account);
    document.body.append(root);

    const loaded = new Promise<unknown>((resolve) => {
      document.addEventListener(
        "storm:viewer-loaded",
        (event) => {
          if (event instanceof CustomEvent) resolve(event.detail);
        },
        { once: true },
      );
    });

    startViewer(root, new URL("https://ts-mc.net/storm-theme/"));

    expect(await loaded).toEqual(guestPayload);
    expect(Array.from(account.children, (child) => child.textContent)).toEqual([
      "Log in",
      "Register",
    ]);
  });
});

describe("footer quick appearance menu", () => {
  it("saves only the appearance from the footer's quick menu and keeps the label in step", async () => {
    const { doc } = installDom();
    doc.cookie =
      "storm_local_preferences=" +
      encodeURIComponent(
        JSON.stringify({
          version: 1,
          appearance: "dark",
          theme: "christmas",
          effects: false,
        }),
      );
    const root = document.createElement("header");
    root.dataset["stormSurface"] = "docs";
    root.dataset["stormSync"] = "local";
    root.dataset["stormBase"] = "https://ts-mc.net/styles/storm/";
    const label = document.createElement("span");
    label.dataset["stormPreferencesLabel"] = "";
    const options = (["system", "light", "dark"] as const).map((value) => {
      const option = document.createElement("button");
      option.dataset["stormAppearanceOption"] = value;
      return option;
    });
    document.body.append(root, label, ...options);

    vi.resetModules();
    const { startStormTheme } = await import("#src/browser.ts");
    await startStormTheme(root);
    expect(
      options.map((option) => option.getAttribute("aria-pressed")),
    ).toEqual(["false", "false", "true"]);

    const click = new Event("click");
    Object.defineProperty(click, "target", { value: options[1] });
    document.dispatchEvent(click);
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();

    expect(decodeURIComponent(doc.cookie)).toContain(
      '{"version":1,"appearance":"light","theme":"christmas","effects":false}',
    );
    expect(doc.documentElement.dataset["stormMode"]).toBe("light");
    expect(label.textContent).toBe("The Storm · Light · Christmas");
    expect(
      options.map((option) => option.getAttribute("aria-pressed")),
    ).toEqual(["false", "true", "false"]);
  });
});

function savedAppearance(cookie: string, appearance: string): string {
  const value = { version: 1, appearance, theme: "christmas", effects: false };
  return `${cookie}=${encodeURIComponent(JSON.stringify(value))}`;
}

async function startLocalSite(): Promise<void> {
  const root = document.createElement("header");
  root.dataset["stormSurface"] = "account";
  root.dataset["stormSync"] = "local";
  root.dataset["stormBase"] = "https://account.example/storm/";
  document.body.append(root);
  vi.resetModules();
  const { startStormTheme } = await import("#src/browser.ts");
  await startStormTheme(root);
}

describe("a site that syncs locally", () => {
  it("starts from the forum's choice until someone chooses there", async () => {
    const { doc } = installDom();
    doc.cookie = savedAppearance("storm_preferences", "dark");
    await startLocalSite();
    expect(doc.documentElement.dataset["stormMode"]).toBe("dark");

    doc.cookie += `; ${savedAppearance("storm_local_preferences", "light")}`;
    await startLocalSite();
    expect(doc.documentElement.dataset["stormMode"]).toBe("light");
  });
});

describe("footer quick appearance menu with forum sync", () => {
  it("waits for the saved preferences and posts overlapping choices in order", async () => {
    installDom();
    const saved = {
      preferences: {
        version: 1,
        appearance: "dark",
        theme: "christmas",
        effects: false,
      },
      csrf: "token-1",
    };
    const posts: URLSearchParams[] = [];
    const preferencesLoaded = Promise.withResolvers<boolean>();
    vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.href;
      if (url.endsWith("/storm-theme/"))
        return Response.json({ themeId: "halloween", revision: "r1" });
      if (url.endsWith("/storm-theme/viewer"))
        return Response.json({
          viewer: null,
          links: {
            login: "https://ts-mc.net/login/",
            register: "https://ts-mc.net/register/",
            account: "https://ts-mc.net/account/",
            "account/alerts": "https://ts-mc.net/account/alerts",
            conversations: "https://ts-mc.net/conversations/",
            logout: "https://ts-mc.net/logout/?t=abc",
          },
        });
      if (url.endsWith("/storm-theme/preferences")) {
        if (init?.method === "POST") {
          if (!(init.body instanceof URLSearchParams))
            throw new TypeError("Expected a form body");
          posts.push(init.body);
          return Response.json({
            ...saved,
            preferences: {
              ...saved.preferences,
              appearance: init.body.get("storm_mode"),
            },
          });
        }
        await preferencesLoaded.promise;
        return Response.json(saved);
      }
      return new Response("not found", { status: 404 });
    });

    const root = document.createElement("header");
    root.dataset["stormSurface"] = "docs";
    root.dataset["stormSync"] = "forum";
    root.dataset["stormApi"] = "https://ts-mc.net/storm-theme/";
    root.dataset["stormBase"] = "https://ts-mc.net/styles/storm/";
    const account = document.createElement("div");
    account.dataset["stormAccount"] = "";
    root.append(account);
    const options = (["system", "light", "dark"] as const).map((value) => {
      const option = document.createElement("button");
      option.dataset["stormAppearanceOption"] = value;
      return option;
    });
    document.body.append(root, ...options);

    vi.resetModules();
    const { startStormTheme } = await import("#src/browser.ts");
    const started = startStormTheme(root);
    for (const option of [options[1], options[0]]) {
      const click = new Event("click");
      Object.defineProperty(click, "target", { value: option });
      document.dispatchEvent(click);
    }
    expect(posts).toHaveLength(0);
    preferencesLoaded.resolve(true);
    await started;
    for (let tick = 0; tick < 20; tick += 1) await Promise.resolve();

    expect(posts.map((body) => body.get("storm_mode"))).toEqual([
      "light",
      "system",
    ]);
    expect(posts.map((body) => body.get("storm_theme"))).toEqual([
      "christmas",
      "christmas",
    ]);
  });
});
