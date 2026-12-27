import { describe, expect, test } from "vitest";
import { liveProblem, needsBridgeToken } from "#protocol/live.ts";

describe("live protocol helpers", () => {
  test("liveProblem reports missing bridge token and returns null when ready", () => {
    const base = {
      replicas: 1,
      readyReplicas: 1,
      podPhase: "Running",
      podReady: true,
      image: "tsmc:1",
      bridge: { connected: false, localPort: null },
      refusal: null,
    };
    expect(liveProblem({ ...base, tokenConfigured: false })).toContain(
      "toolkit mc daemon stop",
    );
    expect(liveProblem({ ...base, tokenConfigured: true })).toBeNull();
  });

  test.each([
    ["/live/status", true],
    ["/live/undo", true],
    ["/targets/live/command", true],
    ["/live/journal?since=x", false],
    ["/files/live/list?path=x", false],
    ["/targets/sbx-000001/command", false],
    ["/sandboxes", false],
  ])("%s needs the bridge token: %s", (route, needed) => {
    expect(needsBridgeToken(route)).toBe(needed);
  });
});
