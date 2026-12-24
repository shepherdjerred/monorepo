import { describe, expect, test, vi } from "vitest";
import { handleAudiButton } from "./audi-button.ts";

const PRESSED_AT = "2026-12-23T22:00:00.000+00:00";

function press(eventType: string, oldState = "2026-12-23T21:00:00.000+00:00") {
  return {
    oldState,
    newState: PRESSED_AT,
    newAttributes: { event_type: eventType },
  };
}

function createRest() {
  return {
    callService: vi.fn(
      (
        _domain: string,
        _service: string,
        _data: Record<string, unknown>,
      ): Promise<void> => Promise.resolve(),
    ),
  };
}

describe("Audi button", () => {
  test("a short press starts the engine once", async () => {
    const rest = createRest();
    await handleAudiButton(rest, press("initial_press"));
    expect(rest.callService).not.toHaveBeenCalled();
    await handleAudiButton(rest, press("short_release"));
    expect(rest.callService.mock.calls).toEqual([
      ["button", "press", { entity_id: "button.s4_sedan_start_engine" }],
      [
        "notify",
        "notify",
        { title: "Audi S4", message: "The engine is running." },
      ],
    ]);
  });

  test("a hold only stops the engine", async () => {
    const rest = createRest();
    for (const type of [
      "initial_press",
      "long_press",
      "repeat",
      "long_release",
    ]) {
      await handleAudiButton(rest, press(type));
    }
    expect(rest.callService.mock.calls).toEqual([
      ["button", "press", { entity_id: "button.s4_sedan_stop_engine" }],
      ["notify", "notify", { title: "Audi S4", message: "The engine is off." }],
    ]);
  });

  test("a refused start is not retried and explains what to check", async () => {
    const rest = createRest();
    rest.callService.mockRejectedValueOnce(new Error("HTTP 500"));
    await handleAudiButton(rest, press("short_release"));
    expect(rest.callService).toHaveBeenCalledTimes(2);
    expect(rest.callService).toHaveBeenLastCalledWith("notify", "notify", {
      title: "Audi S4",
      message:
        "The start was not confirmed. Check that the car is locked and the parking brake is set.",
    });
  });

  test.each(["unavailable", "unknown"])(
    "a reconnect from %s never starts the engine",
    async (oldState) => {
      const rest = createRest();
      await handleAudiButton(rest, press("short_release", oldState));
      expect(rest.callService).not.toHaveBeenCalled();
    },
  );
});
