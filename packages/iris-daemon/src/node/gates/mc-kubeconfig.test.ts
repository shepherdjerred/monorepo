import { describe, expect, it } from "vitest";
import {
  createTokenArgs,
  parseTokenDays,
  renderMcKubeconfig,
} from "#scripts/mc-kubeconfig.ts";

describe("mc-harness kubeconfig", () => {
  it("requests an expiring token bound to the revocation Secret", () => {
    const args = createTokenArgs("admin@torvalds", parseTokenDays(undefined));
    expect(args).toEqual(
      expect.arrayContaining([
        "mc-harness",
        "--duration=720h",
        "--bound-object-kind=Secret",
        "--bound-object-name=mc-harness-remote-token-anchor",
      ]),
    );
    expect(() => parseTokenDays("91")).toThrow();
    expect(() => parseTokenDays("0")).toThrow();
  });

  it("holds one token identity and the context the broker selects", () => {
    expect(
      JSON.parse(renderMcKubeconfig({ ca: "fake-ca", token: "fake-token" })),
    ).toMatchObject({
      clusters: [
        {
          cluster: {
            server: "https://torvalds:6443",
            "certificate-authority-data":
              Buffer.from("fake-ca").toString("base64"),
          },
        },
      ],
      users: [{ name: "mc-harness", user: { token: "fake-token" } }],
      contexts: [{ name: "mc-harness@torvalds" }],
      "current-context": "mc-harness@torvalds",
    });
  });
});
