import { tokens } from "@shepherdjerred/console-ui/tokens.ts";
import { describe, expect, it } from "vitest";
import { editorialMermaidConfig, mermaidErrorHint } from "./mermaid-theme.ts";

describe("editorialMermaidConfig", () => {
  it("builds light and dark editorial themes from console-ui tokens", () => {
    const light = editorialMermaidConfig(false);
    expect(light.securityLevel).toBe("strict");
    expect(light.suppressErrorRendering).toBe(true);
    expect(light.theme).toBe("base");
    expect(light.themeVariables["background"]).toBe(tokens.light.panel);
    expect(light.themeVariables["primaryBorderColor"]).toBe(
      tokens.light.accent,
    );

    const dark = editorialMermaidConfig(true);
    expect(dark.themeVariables["darkMode"]).toBe("true");
    expect(dark.themeVariables["background"]).toBe(tokens.dark.panel);
    expect(dark.themeVariables["primaryBorderColor"]).toBe(tokens.dark.accent);
  });
});

describe("mermaidErrorHint", () => {
  it("flags bare semicolons in sequenceDiagram", () => {
    const hint = mermaidErrorHint(
      "Parse error on line 3",
      "sequenceDiagram\n  A->>B: Step 1; Step 2",
    );
    expect(hint).toContain("semicolons");
  });

  it("suggests quoting brackets or parentheses on syntax errors", () => {
    const hint = mermaidErrorHint(
      "Parse error on line 2: Expecting SQE",
      "flowchart LR\n  A[Node (extra)] --> B[Done]",
    );
    expect(hint).toContain("Quote node labels");
  });

  it("identifies empty blocks and missing diagram headers", () => {
    expect(mermaidErrorHint("error", "   \n")).toContain("empty");
    expect(
      mermaidErrorHint(
        "No diagram type detected matching given configuration",
        "foo -> bar",
      ),
    ).toContain("flowchart LR");
  });
});
