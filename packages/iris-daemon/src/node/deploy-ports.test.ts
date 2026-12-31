import { describe, expect, it } from "vitest";
import { describeUnpublishedPorts } from "#scripts/launch-agents.ts";

const statusJson = JSON.stringify({
  Web: {
    "host.example.com:443": {
      Handlers: { "/": { Proxy: "http://127.0.0.1:8443" } },
    },
  },
});

describe("published ports", () => {
  it("names only the missing port and how to publish it", () => {
    const report = describeUnpublishedPorts({
      statusJson,
      publicHost: "host.example.com",
      sshHost: "host",
      ports: [
        ["443", "8443"],
        ["8446", "8446"],
      ],
    });
    expect(report).toContain("--https=8446 http://127.0.0.1:8446");
    expect(report).not.toContain("--https=443");
  });
});
