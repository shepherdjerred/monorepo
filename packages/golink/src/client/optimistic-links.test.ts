import type { inferRouterOutputs } from "@trpc/server";
import { describe, expect, test } from "vitest";
import type { AppRouter } from "#shared/trpc-contract.ts";
import { optimisticLinks } from "./optimistic-links.ts";

type DirectoryData = inferRouterOutputs<AppRouter>["links"]["list"];

const BASE_DIRECTORY: DirectoryData = {
  viewer: { login: "jerred@sjer.red", displayName: "Jerred" },
  dynamicAliasesEnabled: true,
  writesEnabled: true,
  links: [
    {
      short: "argocd",
      targetUrl: "https://argocd.tailnet.example/",
      kind: "ingress",
      detail: "Tailscale cluster ingress",
    },
    {
      short: "docs",
      targetUrl: "https://docs.example.com/",
      kind: "manual",
      clicks: 7,
      lastClickedAt: "2026-10-01T12:00:00.000Z",
      createdBy: "jerred@sjer.red",
    },
  ],
  shortcuts: [],
};

describe("optimisticLinks", () => {
  test("inserts a new manual link sorted by short name", () => {
    const next = optimisticLinks.upsert(BASE_DIRECTORY, {
      short: "blog",
      targetUrl: "https://sjer.red/",
      nowIso: "2026-12-26T00:00:00.000Z",
    });
    expect(next.links.map((item) => item.short)).toEqual([
      "argocd",
      "blog",
      "docs",
    ]);
    expect(next.links[1]).toEqual({
      short: "blog",
      targetUrl: "https://sjer.red/",
      kind: "manual",
      clicks: 0,
      lastClickedAt: null,
      updatedAt: "2026-12-26T00:00:00.000Z",
    });
  });

  test("edits an existing manual link while preserving clicks and metadata", () => {
    const next = optimisticLinks.upsert(BASE_DIRECTORY, {
      short: "docs",
      targetUrl: "https://docs.example.com/v2",
      nowIso: "2026-12-26T00:00:00.000Z",
    });
    const docs = next.links.find((item) => item.short === "docs");
    expect(docs).toMatchObject({
      short: "docs",
      targetUrl: "https://docs.example.com/v2",
      kind: "manual",
      clicks: 7,
      lastClickedAt: "2026-10-01T12:00:00.000Z",
      createdBy: "jerred@sjer.red",
    });
  });

  test("overrides a dynamic link and preserves it as shadows", () => {
    const overridden = optimisticLinks.upsert(BASE_DIRECTORY, {
      short: "argocd",
      targetUrl: "https://custom-argocd.example.com/",
    });
    const item = overridden.links.find((link) => link.short === "argocd");
    expect(item).toMatchObject({
      short: "argocd",
      kind: "manual",
      targetUrl: "https://custom-argocd.example.com/",
      shadows: {
        kind: "ingress",
        targetUrl: "https://argocd.tailnet.example/",
        detail: "Tailscale cluster ingress",
      },
    });

    // Deleting the override restores the shadowed dynamic link.
    const restored = optimisticLinks.remove(overridden, "argocd");
    expect(restored.links.find((link) => link.short === "argocd")).toEqual({
      short: "argocd",
      kind: "ingress",
      targetUrl: "https://argocd.tailnet.example/",
      detail: "Tailscale cluster ingress",
    });
  });

  test("deletes a standalone manual link", () => {
    const next = optimisticLinks.remove(BASE_DIRECTORY, "docs");
    expect(next.links.map((item) => item.short)).toEqual(["argocd"]);
  });

  test("merges server upsert while keeping shadowed dynamic link", () => {
    const overridden = optimisticLinks.upsert(BASE_DIRECTORY, {
      short: "argocd",
      targetUrl: "https://custom-argocd.example.com/",
    });
    const merged = optimisticLinks.serverUpsert(overridden, {
      short: "argocd",
      targetUrl: "https://custom-argocd.example.com/",
      kind: "manual",
      clicks: 1,
      lastClickedAt: null,
    });
    expect(merged.links.find((item) => item.short === "argocd")).toMatchObject({
      clicks: 1,
      shadows: {
        kind: "ingress",
        targetUrl: "https://argocd.tailnet.example/",
      },
    });
  });
});
