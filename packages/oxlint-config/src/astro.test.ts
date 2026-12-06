import { describe, expect, it } from "vitest";
import { astroLintConfig } from "./astro.js";

describe("astroLintConfig", () => {
  it("scopes rules strictly to **/*.astro without projectService", () => {
    const configs = astroLintConfig();
    const ignoreConfig = configs[0];
    expect(ignoreConfig?.ignores).toContain("**/*.ts");
    expect(ignoreConfig?.ignores).toContain("**/*.tsx");

    const astroRuleConfig = configs.find(
      (entry) => entry.rules && "astro/valid-compile" in entry.rules,
    );
    expect(astroRuleConfig?.files).toEqual(["**/*.astro"]);
    expect(astroRuleConfig?.rules?.["astro/valid-compile"]).toBe("error");

    const a11yConfig = configs.find(
      (entry) => entry.rules && "jsx-a11y/alt-text" in entry.rules,
    );
    expect(a11yConfig?.files).toEqual(["**/*.astro"]);
    expect(a11yConfig?.rules?.["jsx-a11y/alt-text"]).toBe("error");
    expect(a11yConfig?.rules?.["jsx-a11y/interactive-supports-focus"]).toBe(
      "error",
    );
  });

  it("omits jsx-a11y rules when accessibility is false", () => {
    const configs = astroLintConfig({ accessibility: false });
    const a11yConfig = configs.find(
      (entry) => entry.rules && "jsx-a11y/alt-text" in entry.rules,
    );
    expect(a11yConfig).toBeUndefined();
  });
});
