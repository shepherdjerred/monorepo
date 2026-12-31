import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { App } from "#src/app.tsx";
import { buildBlueMap531App } from "#src/engine/fake-bluemap.ts";
import { LiveMapEngine } from "#src/engine/livemap-bridge.ts";
import { MockLiveMapEngine } from "#src/engine/mock-engine.ts";
import { REMEMBERED_IDENTITY_KEY } from "#src/engine/player-locator.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
let host: HTMLElement | undefined;

function mount(node: ReactNode): HTMLElement {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(node);
  });
  return host;
}

function findButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find((btn) =>
    btn.textContent.includes(label),
  );
}

function dispatchViewerLoaded(
  username: string,
  minecraftName: string | null,
): void {
  document.dispatchEvent(
    new CustomEvent("storm:viewer-loaded", {
      detail: { viewer: { username, minecraftName } },
    }),
  );
}

beforeEach(() => {
  localStorage.removeItem(REMEMBERED_IDENTITY_KEY);
  globalThis.history.replaceState({}, "", "/");
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  document.body.replaceChildren();
  root = undefined;
  host = undefined;
});

describe("Storm LiveMap Concept C UI", () => {
  test("switches worlds from StormIsland and respects per-map view mode flags", async () => {
    const engine = new MockLiveMapEngine();
    mount(<App engine={engine} locateApiUrl={null} />);

    const worldTrigger =
      document.querySelector<HTMLButtonElement>(".c-world-cap");
    expect(worldTrigger?.textContent).toContain("Hearthland (/spawn)");

    act(() => {
      worldTrigger?.click();
    });

    const creativeBtn = findButton("Creative");
    expect(creativeBtn).toBeDefined();

    await act(async () => {
      creativeBtn?.click();
      await Promise.resolve();
    });

    expect(engine.getSnapshot().activeMapId).toBe("creative");
    expect(worldTrigger?.textContent).toContain("Creative");

    // Creative has freeFlightView: false in mock engine
    const flyBtn = findButton("Fly");
    expect(flyBtn?.disabled).toBe(true);
  });

  test("unified search jumps to markers and coordinates and supports / and Escape shortcuts", async () => {
    const engine = new MockLiveMapEngine();
    mount(<App engine={engine} locateApiUrl={null} />);

    const input = document.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    );
    expect(input).not.toBeNull();

    // Pressing "/" focuses search
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "/", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(input);

    // Type marker name
    const descriptor = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    );
    act(() => {
      descriptor?.set?.call(input, "Colosseum");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const option = document.querySelector<HTMLButtonElement>('[role="option"]');
    expect(option?.textContent).toContain("Colosseum");

    await act(async () => {
      option?.click();
      await Promise.resolve();
    });

    expect(engine.getCameraPose().x).toBe(-120);
    expect(engine.getCameraPose().z).toBe(185);

    // Open inspector then Escape closes it
    act(() => {
      findButton("Layers")?.click();
    });
    expect(document.querySelector(".c-inspector")).not.toBeNull();

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(document.querySelector(".c-inspector")).toBeNull();
  });

  test("auto-centers on 1 IP match, offers Follow Live & Not me, and never mentions network matching", async () => {
    const engine = new MockLiveMapEngine();
    await act(async () => {
      mount(
        <App
          engine={engine}
          initialIpMatches={[
            {
              uuid: "11111111-1111-4111-8111-111111111111",
              name: "XiguaJerred",
            },
          ]}
        />,
      );
      await Promise.resolve();
    });

    const banner = document.querySelector(".c-locate-banner");
    expect(banner?.textContent).toContain("Centered on XiguaJerred");
    expect(banner?.textContent).toContain("Follow Live");
    expect(banner?.textContent).toContain("Not me");
    expect(banner?.textContent.toLowerCase()).not.toContain("network");

    // Live dot is visible on Locate Me button
    expect(document.querySelector(".lm-locate-dot.is-visible")).not.toBeNull();

    // Clicking Follow Live transitions banner to Following + Stop
    await act(async () => {
      findButton("Follow Live")?.click();
      await Promise.resolve();
    });

    expect(engine.getSnapshot().followingPlayerName).toBe("XiguaJerred");
    expect(document.querySelector(".c-locate-banner")?.textContent).toContain(
      "Following XiguaJerred",
    );

    act(() => {
      findButton("Stop")?.click();
    });
    expect(engine.getSnapshot().followingPlayerUuid).toBeNull();
  });

  test("shows household disambiguation banner when 2+ players match IP", async () => {
    const engine = new MockLiveMapEngine();
    await act(async () => {
      mount(
        <App
          engine={engine}
          initialIpMatches={[
            {
              uuid: "11111111-1111-4111-8111-111111111111",
              name: "XiguaJerred",
            },
            {
              uuid: "22222222-2222-4222-8222-222222222222",
              name: "AlexBuilder",
            },
          ]}
        />,
      );
      await Promise.resolve();
    });

    const banner = document.querySelector(".c-locate-banner");
    expect(banner?.textContent).toContain("Choose your player:");
    expect(banner?.textContent).toContain("XiguaJerred");
    expect(banner?.textContent).toContain("AlexBuilder");

    // Choosing AlexBuilder switches world to frontier and follows
    await act(async () => {
      findButton("AlexBuilder")?.click();
      await Promise.resolve();
    });

    expect(engine.getSnapshot().activeMapId).toBe("frontier");
    expect(engine.getSnapshot().followingPlayerName).toBe("AlexBuilder");
  });

  test("toggles layers via Base UI Switch and displays the renderer attribution in Display panel", () => {
    const engine = new MockLiveMapEngine();
    mount(<App engine={engine} locateApiUrl={null} />);

    // Layers panel
    act(() => {
      findButton("Layers")?.click();
    });

    const townsSwitch = document.querySelector<HTMLElement>(
      '[aria-label="Toggle Towns"]',
    );
    expect(townsSwitch).not.toBeNull();
    expect(engine.getSnapshot().markerSets[0]?.visible).toBe(true);

    act(() => {
      townsSwitch?.click();
    });
    expect(engine.getSnapshot().markerSets[0]?.visible).toBe(false);

    // Display panel
    act(() => {
      findButton("Display")?.click();
    });
    const inspector = document.querySelector(".c-inspector");
    expect(inspector?.textContent).toContain("Powered by BlueMap.");
    expect(inspector?.textContent).toContain(
      "Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.",
    );
    expect(inspector?.textContent).not.toContain("Server IP: ts-mc.net");

    // Free flight banner
    act(() => {
      findButton("Fly")?.click();
    });
    expect(document.querySelector(".c-locate-banner")?.textContent).toContain(
      "Free Flight:",
    );
  });

  test("credits the running engine's version and leaves typed keys in search", () => {
    const { app } = buildBlueMap531App();
    globalThis.bluemap = app;
    const engine = new LiveMapEngine();
    mount(<App engine={engine} locateApiUrl={null} />);

    act(() => {
      findButton("Display")?.click();
    });
    expect(document.querySelector(".c-inspector")?.textContent).toContain(
      "Powered by BlueMap 5.31.",
    );

    const engineKeys: string[] = [];
    const engineListener = (event: KeyboardEvent) => {
      engineKeys.push(event.key);
    };
    globalThis.addEventListener("keydown", engineListener);
    const search = document.querySelector<HTMLInputElement>(
      'input[role="combobox"]',
    );
    act(() => {
      for (const key of ["w", "a", "s", "d", "ArrowLeft"]) {
        search?.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      }
    });
    expect(engineKeys).toEqual([]);

    globalThis.removeEventListener("keydown", engineListener);
    engine.dispose();
    globalThis.bluemap = undefined;
  });

  test("renders WebGL2 fallback when WebGL2 is unavailable", () => {
    const engine = new MockLiveMapEngine();
    mount(<App engine={engine} webGlSupported={false} />);

    expect(document.body.textContent).toContain(
      "WebGL2 is required for LiveMap",
    );
  });
});

describe("Storm LiveMap follow survives auto-locate", () => {
  test("keeps following when the same player's identity tier changes", async () => {
    const engine = new MockLiveMapEngine();
    await act(async () => {
      mount(
        <App
          engine={engine}
          initialIpMatches={[
            {
              uuid: "11111111-1111-4111-8111-111111111111",
              name: "XiguaJerred",
            },
          ]}
        />,
      );
      await Promise.resolve();
    });
    expect(document.querySelector(".c-locate-banner")?.textContent).toContain(
      "Centered on XiguaJerred",
    );

    await act(async () => {
      findButton("Follow Live")?.click();
      await Promise.resolve();
    });
    expect(engine.getSnapshot().followingPlayerName).toBe("XiguaJerred");

    // The forum session resolves the same player through a higher tier.
    await act(async () => {
      dispatchViewerLoaded("ForumName", "XiguaJerred");
      await Promise.resolve();
    });

    expect(engine.getSnapshot().followingPlayerName).toBe("XiguaJerred");
    expect(document.querySelector(".c-locate-banner")?.textContent).toContain(
      "Following XiguaJerred",
    );
  });

  test("never cancels a follow the viewer started when auto-locate resolves later", async () => {
    const engine = new MockLiveMapEngine();
    await act(async () => {
      mount(<App engine={engine} locateApiUrl={null} />);
      await Promise.resolve();
    });

    act(() => {
      findButton("Players")?.click();
    });
    const alexRow = [...document.querySelectorAll(".lm-row")].find((row) =>
      row.textContent.includes("AlexBuilder"),
    );
    const followAlex = [...(alexRow?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent === "Follow",
    );
    await act(async () => {
      followAlex?.click();
      await Promise.resolve();
    });
    expect(engine.getSnapshot().followingPlayerName).toBe("AlexBuilder");
    const followedPose = engine.getCameraPose();

    // Signing in later identifies the viewer as a different online player.
    await act(async () => {
      dispatchViewerLoaded("ForumName", "XiguaJerred");
      await Promise.resolve();
    });

    expect(engine.getSnapshot().followingPlayerName).toBe("AlexBuilder");
    expect(engine.getSnapshot().activeMapId).toBe("frontier");
    expect(engine.getCameraPose()).toEqual(followedPose);
  });

  test("does not locate a matching forum username without a verified Minecraft link", async () => {
    const engine = new MockLiveMapEngine();
    await act(async () => {
      mount(<App engine={engine} locateApiUrl={null} />);
      await Promise.resolve();
    });
    const originalPose = engine.getCameraPose();
    await act(async () => {
      dispatchViewerLoaded("XiguaJerred", null);
      await Promise.resolve();
    });
    expect(engine.getSnapshot().followingPlayerName).toBeNull();
    expect(engine.getCameraPose()).toEqual(originalPose);
  });
});
