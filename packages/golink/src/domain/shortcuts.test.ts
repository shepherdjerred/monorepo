import { describe, expect, it } from "vitest";
import { buildCatalog, resolveRedirect } from "./resolver.ts";

describe("typed references", () => {
  const baseOpts = {
    manualLinks: [],
    ingressHosts: [],
    platformSites: [],
    tailnetDomain: "example.ts.net",
    dynamicAliasesEnabled: true,
  };

  it.each([
    ["AI-123", "https://tracker.example.ts.net/issues/AI-123"],
    ["sj-4", "https://tracker.example.ts.net/issues/SJ-4"],
    ["FM-9", "https://tracker.example.ts.net/forum/FM-9"],
    ["INC-12", "https://hub.example.ts.net/incidents/INC-12"],
    ["sec-7", "https://hub.example.ts.net/security/findings?q=SEC-7&focus=0"],
    ["MB-31", "https://hub.example.ts.net/merge"],
    ["MT-5", "https://hub.example.ts.net/merge"],
    ["PR-6923", "https://github.com/shepherdjerred/monorepo/pull/6923"],
  ])("resolves go/%s to its page", (short, location) => {
    expect(resolveRedirect({ ...baseOpts, short })).toEqual({
      kind: "shortcut",
      matchedShort: short.toLowerCase(),
      location,
    });
  });

  it.each([
    "sha-256",
    "exp-1",
    "err-1",
    "ai-0",
    "ai-1x",
    "xai-1",
    "oven-sh/bun#12",
    "shepherdjerred/other#12",
  ])("resolves nothing for go/%s", (short) => {
    expect(resolveRedirect({ ...baseOpts, short })).toBeNull();
  });

  it("resolves nothing below a reference", () => {
    expect(
      resolveRedirect({ ...baseOpts, short: "inc-12", subpath: "x" }),
    ).toBeNull();
    expect(
      resolveRedirect({ ...baseOpts, short: "inc", subpath: "12" }),
    ).toBeNull();
  });

  it("lets a stored link or a discovered host with the same name win", () => {
    const stored = {
      short: "inc-12",
      targetUrl: "https://wiki.sjer.red/postmortem",
      createdBy: "tester",
      clicks: 0,
      lastClickedAt: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const ingressHosts = ["inc-12", "mb-31"];
    expect(
      resolveRedirect({
        ...baseOpts,
        short: "INC-12",
        manualLinks: [stored],
        ingressHosts,
      }),
    ).toMatchObject({
      kind: "manual",
      location: "https://wiki.sjer.red/postmortem",
    });
    expect(
      resolveRedirect({ ...baseOpts, short: "MB-31", ingressHosts }),
    ).toMatchObject({
      kind: "ingress",
      location: "https://mb-31.example.ts.net/",
    });
  });

  it("follows the flag that gates every shortcut", () => {
    expect(
      resolveRedirect({
        ...baseOpts,
        short: "inc-12",
        dynamicAliasesEnabled: false,
      }),
    ).toBeNull();
  });
});

it("lists shortcut examples that resolve to the address they show", () => {
  const options = {
    manualLinks: [],
    ingressHosts: [],
    platformSites: [],
    tailnetDomain: "example.ts.net",
    dynamicAliasesEnabled: true,
  };
  for (const shortcut of buildCatalog(options).shortcuts) {
    const [short = "", ...rest] = shortcut.exampleShort.split("/");
    expect(
      resolveRedirect({ ...options, short, subpath: rest.join("/") })?.location,
    ).toBe(shortcut.exampleTargetUrl);
  }
});
