import { describe, expect, test } from "vitest";
import { readRoute, voiceNotePath } from "./routes.ts";

describe("routes", () => {
  test("parses /voice-notes with and without a note query parameter", () => {
    const listRoute = readRoute("/voice-notes", "");
    expect(listRoute.screen).toBe("voice-notes");
    expect(listRoute.voiceNoteId).toBeNull();

    const detailRoute = readRoute("/voice-notes", "?note=vn-42");
    expect(detailRoute.screen).toBe("voice-notes");
    expect(detailRoute.voiceNoteId).toBe("vn-42");
  });

  test("builds voice note paths cleanly", () => {
    expect(voiceNotePath()).toBe("/voice-notes");
    expect(voiceNotePath(null)).toBe("/voice-notes");
    expect(voiceNotePath("")).toBe("/voice-notes");
    expect(voiceNotePath("vn-42")).toBe("/voice-notes?note=vn-42");
  });

  test("preserves existing workspace routes", () => {
    expect(readRoute("/today", "")).toMatchObject({
      screen: "tasks",
      destination: { kind: "section", section: "today" },
      voiceNoteId: null,
    });
    expect(readRoute("/inbox", "?task=t-1")).toMatchObject({
      screen: "tasks",
      destination: { kind: "section", section: "inbox" },
      taskId: "t-1",
    });
    expect(readRoute("/unknown/extra/path", "").screen).toBe("missing");
  });
});
