import { describe, expect, it } from "vitest";
import { classifyMacOsPromptWindows } from "#src/node/macos-prompts.ts";

describe("classifyMacOsPromptWindows", () => {
  it("ignores idle 4x4 UserNotificationCenter sentinel and ordinary app windows", () => {
    const detected = classifyMacOsPromptWindows([
      {
        id: 535,
        pid: 100,
        owner: "UserNotificationCenter",
        title: "",
        layer: 8,
        alpha: 1,
        width: 4,
        height: 4,
      },
      {
        id: 10,
        pid: 200,
        owner: "Window Server",
        title: "Menubar",
        layer: 24,
        alpha: 1,
        width: 1920,
        height: 30,
      },
      {
        id: 11,
        pid: 300,
        owner: "Safari",
        title: "Docs",
        layer: 0,
        alpha: 1,
        width: 1200,
        height: 800,
      },
    ]);
    expect(detected).toEqual([]);
  });

  it("detects active TCC / SecurityAgent dialogs and deduplicates by owner", () => {
    const detected = classifyMacOsPromptWindows([
      {
        id: 700,
        pid: 400,
        owner: "UserNotificationCenter",
        title: "",
        layer: 8,
        alpha: 1,
        width: 260,
        height: 220,
      },
      {
        id: 701,
        pid: 400,
        owner: "UserNotificationCenter",
        title: "",
        layer: 8,
        alpha: 1,
        width: 310,
        height: 250,
      },
      {
        id: 702,
        pid: 401,
        owner: "SecurityAgent",
        title: "Authentication",
        layer: 1000,
        alpha: 1,
        width: 420,
        height: 280,
      },
      {
        id: 703,
        pid: 402,
        owner: "CoreServicesUIAgent",
        title: "",
        layer: 8,
        alpha: 0,
        width: 360,
        height: 200,
      },
    ]);
    expect(detected).toHaveLength(2);
    expect(detected[0]).toMatchObject({
      id: 701,
      owner: "UserNotificationCenter",
      kind: "permission",
    });
    expect(detected[1]).toMatchObject({
      id: 702,
      owner: "SecurityAgent",
      kind: "auth",
    });
  });
});
