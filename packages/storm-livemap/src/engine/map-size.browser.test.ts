import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildBlueMap531App } from "#src/engine/fake-bluemap.ts";
import type { BlueMapInnerControls } from "#src/engine/livemap-contract.ts";
import { keepMapSized } from "#src/engine/map-size.ts";

const resized = vi.fn<() => void>();
let container: HTMLElement;
let stop: () => void;

async function settle(): Promise<void> {
  // The observer reports after layout, then waits one frame more.
  for (let frame = 0; frame < 3; frame += 1) {
    await new Promise((resolve) => {
      requestAnimationFrame(resolve);
    });
  }
}

function useControls(controls: BlueMapInnerControls | null): void {
  const { app } = buildBlueMap531App();
  globalThis.bluemap = {
    ...app,
    mapViewer: { ...app.mapViewer, controlsManager: { controls } },
  };
}

function press(): void {
  container.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
}

beforeEach(async () => {
  container = document.createElement("div");
  container.style.cssText = "width: 400px; height: 300px";
  document.body.append(container);
  useControls({});
  globalThis.addEventListener("resize", resized);
  stop = keepMapSized(container);
  await settle();
  resized.mockClear();
});

afterEach(() => {
  stop();
  globalThis.removeEventListener("resize", resized);
  container.remove();
  Reflect.deleteProperty(globalThis, "bluemap");
});

describe("keepMapSized", () => {
  test("announces a container that changes size by itself, once per frame", async () => {
    container.style.height = "250px";
    container.style.width = "350px";
    await settle();
    expect(resized).toHaveBeenCalledTimes(1);
  });

  test("leaves a press alone when the controls know the size", () => {
    press();
    expect(resized).not.toHaveBeenCalled();
  });

  test("tells controls that were off during a change, before they move the map", async () => {
    const mapControls: BlueMapInnerControls = {};
    const flyControls: BlueMapInnerControls = {};
    useControls(mapControls);
    press();
    useControls(flyControls);
    container.style.height = "200px";
    await settle();
    resized.mockClear();

    press();
    expect(resized).not.toHaveBeenCalled();

    useControls(mapControls);
    press();
    expect(resized).toHaveBeenCalledTimes(1);
    press();
    expect(resized).toHaveBeenCalledTimes(1);
  });

  test("stops when asked", async () => {
    stop();
    container.style.height = "100px";
    await settle();
    useControls({});
    press();
    expect(resized).not.toHaveBeenCalled();
  });
});
