import { describe, expect, test } from "vitest";

import { isGoFormatCandidate } from "./golangci-fmt.ts";

describe("isGoFormatCandidate", () => {
  test("includes Go files in modules and in trees with no go.mod", () => {
    expect(
      isGoFormatCandidate("packages/homelab/images/velero-plugin/stream.go"),
    ).toBe(true);
    expect(
      isGoFormatCandidate(
        "packages/dotfiles/dot_agents/skills/terraform-provider-development/assets/main.go",
      ),
    ).toBe(true);
  });

  test("ignores sandbox and non-Go files", () => {
    expect(isGoFormatCandidate("sandbox/practice/go-wiki/src/wiki.go")).toBe(
      false,
    );
    expect(isGoFormatCandidate("packages/errors-go/go.mod")).toBe(false);
  });
});
