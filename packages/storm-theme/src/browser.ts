import { z } from "zod";
import { startAppearanceMenus } from "./appearance.ts";
import { resolveTheme, themeCatalog, ThemeIdSchema } from "./catalog.ts";
import {
  defaultPreferences,
  localPreferenceCookie,
  PreferencesSchema,
  readPreferences,
  preferenceCookie,
  type StormPreferences,
} from "./preferences.ts";
import { createEffectsController } from "./effects.ts";
import { applySurface, SurfaceSchema, syncControls } from "./surface.ts";
import { startViewer } from "./viewer.ts";

const StateSchema = z.object({ themeId: ThemeIdSchema, revision: z.string() });
const ResponseSchema = z.object({
  preferences: PreferencesSchema,
  csrf: z.string().min(1),
});

const startedRoots = new WeakMap<HTMLElement, Promise<void>>();

async function request(url: URL, options?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { credentials: "include", ...options });
  if (!response.ok)
    throw new Error(`Theme request failed: ${String(response.status)}`);
  return response.json();
}

/**
 * A site that syncs locally starts from the forum's choice, when it can see that
 * cookie, until someone chooses there.
 */
function savedPreferences(cookieName: string): StormPreferences {
  return (
    readPreferences(document.cookie, cookieName) ??
    readPreferences(document.cookie, preferenceCookie) ?? {
      ...defaultPreferences,
    }
  );
}

export async function startStormTheme(root: HTMLElement): Promise<void> {
  const existing = startedRoots.get(root);
  if (existing !== undefined) {
    await existing;
    return;
  }
  const sync = z
    .enum(["forum", "local"])
    .parse(root.dataset["stormSync"] ?? "forum");
  const surface = SurfaceSchema.parse(root.dataset["stormSurface"] ?? "forum");
  // Standalone sites own their header and controls; the forum renders natively.
  const standalone = surface !== "forum";
  const apiValue = root.dataset["stormApi"],
    baseValue = root.dataset["stormBase"];
  if (
    baseValue === undefined ||
    baseValue === "" ||
    (sync === "local" && !standalone) ||
    (sync === "forum" && (apiValue === undefined || apiValue === ""))
  )
    throw new Error("Storm theme bootstrap is incomplete");
  const api =
      sync === "forum"
        ? new URL(z.string().min(1).parse(apiValue), location.href)
        : undefined,
    assetBase = new URL(baseValue, location.href);
  const startup = (async () => {
    if (standalone && api) startViewer(root, api);
    async function copyAddress(event: Event) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest<HTMLButtonElement>("[data-storm-copy]");
      if (!button) return;
      const address = button.dataset["stormCopy"];
      if (address === undefined || address === "")
        throw new Error("Missing server address");
      const edition = z
        .enum(["java", "bedrock"])
        .parse(button.dataset["stormEdition"]);
      const field = z
        .enum(["address", "port"])
        .parse(button.dataset["stormField"]);
      const feedback = button
        .closest(".stormJoin")
        ?.querySelector("[data-storm-copy-status]");
      try {
        await navigator.clipboard.writeText(address);
      } catch {
        if (feedback)
          feedback.textContent = `Copy ${button.dataset["stormCopyLabel"] ?? "server IP"}: ${address}`;
        return;
      }
      if (feedback)
        feedback.textContent = `${button.dataset["stormCopyLabel"] ?? "Server IP"} copied.`;
      root.ownerDocument.dispatchEvent(
        new CustomEvent("storm:server-address-copied", {
          detail: { edition, field, surface },
        }),
      );
    }
    root.ownerDocument.addEventListener("click", (event) => {
      void copyAddress(event);
    });
    const media = matchMedia("(prefers-color-scheme: dark)"),
      reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const cookieName =
      sync === "local" ? localPreferenceCookie : preferenceCookie;
    let preferences = savedPreferences(cookieName);
    let publicTheme = resolveTheme("auto", true, new Date()),
      csrf = "";
    const layer = document.createElement("div");
    layer.className = "stormEffects";
    layer.setAttribute("aria-hidden", "true");
    document.body.prepend(layer);
    const ledgeLayer = document.createElement("div");
    ledgeLayer.className = "stormEffectsLedges";
    ledgeLayer.setAttribute("aria-hidden", "true");
    document.body.append(ledgeLayer);
    const effects = createEffectsController(layer, ledgeLayer);
    const controls = standalone ? document : root;
    const status = controls.querySelector<HTMLElement>("[data-storm-status]");

    function apply() {
      const mode =
        preferences.appearance === "system"
          ? media.matches
            ? "dark"
            : "light"
          : preferences.appearance;
      const id = preferences.theme === "auto" ? publicTheme : preferences.theme;
      const theme = themeCatalog.themes.find(
        (candidate) => candidate.id === id,
      );
      if (!theme) throw new Error("Unknown Storm theme");
      document.documentElement.dataset["stormAppearance"] =
        preferences.appearance;
      applySurface(theme, mode, surface, assetBase);
      effects.update(
        theme.effect,
        mode,
        preferences.effects &&
          root.dataset["stormEffects"] !== "off" &&
          !reduced.matches,
      );
      syncControls(controls, preferences);
    }
    async function refresh() {
      if (!api) {
        publicTheme = resolveTheme("auto", true, new Date());
        apply();
        return;
      }
      const endpoint = new URL(api.href.replace(/\/?$/, "/") + "preferences");
      const [state, saved] = await Promise.all([
        request(api).then((value) => StateSchema.parse(value)),
        request(endpoint).then((value) => ResponseSchema.parse(value)),
      ]);
      publicTheme = state.themeId;
      preferences = saved.preferences;
      csrf = saved.csrf;
      apply();
      if (status) status.textContent = "";
    }
    async function save(next: StormPreferences) {
      if (!api) {
        const value = encodeURIComponent(JSON.stringify(next));
        if (
          "cookieStore" in globalThis &&
          typeof cookieStore.set === "function"
        ) {
          await cookieStore.set({
            name: cookieName,
            value,
            path: "/",
            expires: Date.now() + 31_536_000_000,
            sameSite: "lax",
          });
        } else {
          const targetDocument = root.ownerDocument;
          targetDocument.cookie = `${cookieName}=${value}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
        }
        preferences = next;
        apply();
        if (status) status.textContent = "Saved.";
        return;
      }
      if (!csrf) await refresh();
      const body = new URLSearchParams({
        storm_mode: next.appearance,
        storm_theme: next.theme,
        storm_effects: next.effects ? "1" : "0",
        t: csrf,
        _xfToken: csrf,
      });
      const saved = ResponseSchema.parse(
        await request(new URL(api.href.replace(/\/?$/, "/") + "preferences"), {
          method: "POST",
          body,
        }),
      );
      preferences = saved.preferences;
      csrf = saved.csrf;
      apply();
      if (status) status.textContent = "Saved.";
    }
    function error(value: unknown) {
      if (status)
        status.textContent =
          "Couldn't sync theme preferences. Please try again.";
      console.error(
        "Storm theme synchronization failed",
        value instanceof Error ? value.message : "Unknown response",
      );
    }
    async function submit(form: HTMLFormElement) {
      const fields = new FormData(form);
      const next = PreferencesSchema.parse({
        version: 1,
        appearance: fields.get("storm_mode"),
        theme: fields.get("storm_theme"),
        effects: fields.has("storm_effects"),
      });
      const button = form.querySelector<HTMLButtonElement>(
        'button[type="submit"]',
      );
      if (button) button.disabled = true;
      form.setAttribute("aria-busy", "true");
      if (status) status.textContent = "Saving…";
      try {
        await enqueue(() => save(next));
      } finally {
        if (button) button.disabled = false;
        form.removeAttribute("aria-busy");
      }
    }
    async function run(operation: () => Promise<void>) {
      try {
        await operation();
      } catch (error_) {
        error(error_);
      }
    }
    // Saves run one at a time, in the order they were requested, and only
    // after the initial refresh has loaded the saved preferences, so a quick
    // second choice cannot be overwritten by an older response and a choice
    // made before the first load cannot post defaults over the saved theme.
    const initialLoad = Promise.withResolvers<boolean>();
    let saves = initialLoad.promise;
    async function enqueue(operation: () => Promise<void>): Promise<void> {
      const previous = saves;
      const turn = Promise.withResolvers<boolean>();
      saves = turn.promise;
      await previous;
      try {
        await operation();
      } finally {
        turn.resolve(true);
      }
    }
    controls
      .querySelectorAll<HTMLFormElement>("[data-storm-preferences]")
      .forEach((form) => {
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          void run(() => submit(form));
        });
      });
    if (standalone)
      startAppearanceMenus(root.ownerDocument, (appearance) =>
        run(() =>
          enqueue(() =>
            save(PreferencesSchema.parse({ ...preferences, appearance })),
          ),
        ),
      );
    media.addEventListener("change", () => {
      if (preferences.appearance === "system") apply();
    });
    reduced.addEventListener("change", apply);
    document.addEventListener("visibilitychange", () => {
      effects.setPaused(document.hidden);
      if (!document.hidden) void run(refresh);
    });
    document.addEventListener("xf:variation-change", () => {
      void run(refresh);
    });
    apply();
    try {
      await refresh();
    } finally {
      initialLoad.resolve(true);
    }
  })();
  startedRoots.set(root, startup);
  await startup;
}

async function initializeStormTheme(): Promise<void> {
  const root = document.querySelector("#storm-theme-root");
  if (!(root instanceof HTMLElement)) return;
  try {
    await startStormTheme(root);
  } catch (error) {
    console.error(
      "Storm theme initialization failed",
      error instanceof Error ? error.message : "Unknown response",
    );
  }
}
if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        void initializeStormTheme();
      },
      { once: true },
    );
  } else {
    void initializeStormTheme();
  }
}
