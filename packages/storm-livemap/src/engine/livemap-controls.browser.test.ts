import { afterEach, describe, expect, test } from "vitest";
import { buildBlueMap531App } from "#src/engine/fake-bluemap.ts";
import { LiveMapEngine } from "#src/engine/livemap-bridge.ts";
import { keepKeysInTextField } from "#src/engine/livemap-controls.ts";

function startEngine() {
  const fake = buildBlueMap531App();
  globalThis.bluemap = fake.app;
  return { ...fake, engine: new LiveMapEngine() };
}

afterEach(() => {
  globalThis.bluemap = undefined;
  document.body.replaceChildren();
});

describe("LiveMap controls on BlueMap 5.31", () => {
  test("starts from the engine's saved settings and version", () => {
    const { engine } = startEngine();

    expect(engine.getSnapshot().controlsSettings).toEqual({
      mouseSensitivity: 1.6,
      invertMouse: true,
      screenshotToClipboard: true,
    });
    expect(engine.getSnapshot().engineVersion).toBe("5.31");
    engine.dispose();
  });

  test("applies Fly mouse speed and inversion, then saves them", () => {
    const { app, engine, updateControlsSpy, saveSettingsSpy } = startEngine();

    engine.setControlsSettings({ mouseSensitivity: 2.2 });
    engine.setControlsSettings({ invertMouse: false });

    expect(app.appState?.controls?.mouseSensitivity).toBe(2.2);
    expect(app.appState?.controls?.invertMouse).toBe(false);
    expect(updateControlsSpy).toHaveBeenCalledTimes(2);
    expect(saveSettingsSpy).toHaveBeenCalledTimes(2);
    engine.dispose();
  });

  test("turns copying a picture off and on", () => {
    const { app, engine, saveSettingsSpy } = startEngine();

    engine.setControlsSettings({ screenshotToClipboard: false });
    expect(app.appState?.screenshot?.clipboard).toBe(false);
    expect(engine.getSnapshot().controlsSettings.screenshotToClipboard).toBe(
      false,
    );
    engine.setControlsSettings({ screenshotToClipboard: true });
    expect(app.appState?.screenshot?.clipboard).toBe(true);
    expect(saveSettingsSpy).toHaveBeenCalledTimes(2);
    engine.dispose();
  });

  test("pauses tile loading through the engine's setting", () => {
    const { app, engine, saveSettingsSpy } = startEngine();

    engine.setPauseTileLoading(true);

    expect(app.appState?.controls?.pauseTileLoading).toBe(true);
    expect(engine.getSnapshot().renderSettings.pauseTileLoading).toBe(true);
    expect(saveSettingsSpy).toHaveBeenCalledTimes(1);
    engine.dispose();
  });

  test("saves picture quality, view distances and chunk borders", () => {
    const { engine, saveSettingsSpy } = startEngine();

    engine.setSuperSampling(2);
    engine.setViewDistances(300, 4000);
    engine.setChunkBorders(false);

    expect(saveSettingsSpy).toHaveBeenCalledTimes(3);
    engine.dispose();
  });

  test("does not announce BlueMap's routine save", () => {
    const { engine } = startEngine();
    const messages: string[] = [];
    engine.onAlert((message) => {
      messages.push(message);
    });

    for (const message of ["Settings saved!", "Settings loaded!"]) {
      globalThis.dispatchEvent(
        new CustomEvent("bluemapAlert", {
          detail: { message, level: "info" },
        }),
      );
    }

    expect(messages).toEqual(["Settings loaded!"]);
    engine.dispose();
  });
});

describe("typing in a LiveMap field", () => {
  test.each(["input", "textarea", "select"])(
    "keeps keys typed in a %s away from the engine's window listener",
    (tag) => {
      const field = document.createElement(tag);
      document.body.append(field);
      const reachedWindow: string[] = [];
      const engineListener = (event: KeyboardEvent) => {
        reachedWindow.push(event.key);
      };
      document.addEventListener("keydown", keepKeysInTextField);
      globalThis.addEventListener("keydown", engineListener);

      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "w", bubbles: true }),
      );
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "d", bubbles: true }),
      );

      expect(reachedWindow).toEqual(["d"]);
      document.removeEventListener("keydown", keepKeysInTextField);
      globalThis.removeEventListener("keydown", engineListener);
    },
  );
});
