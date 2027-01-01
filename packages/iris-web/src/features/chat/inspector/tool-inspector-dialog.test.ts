import { describe, expect, test } from "vitest";
import { parseToolInputDetails } from "#src/features/chat/inspector/tool-inspector-dialog.tsx";

describe("parseToolInputDetails", () => {
  test("parses python tool input with packages", () => {
    const res = parseToolInputDetails("python", {
      title: "Analyze CSV",
      code: "import pandas as pd\nprint(1)",
      packages: ["pandas"],
    });
    expect(res.language).toBe("python");
    expect(res.label).toBe("Python");
    expect(res.code).toBe("import pandas as pd\nprint(1)");
    expect(res.packages).toEqual(["pandas"]);
  });

  test("parses typescript tool input", () => {
    const res = parseToolInputDetails("typescript", {
      code: "const x: number = 42;\nconsole.log(x);",
    });
    expect(res.language).toBe("ts");
    expect(res.label).toBe("TypeScript");
  });

  test("parses bash command input", () => {
    const res = parseToolInputDetails("bash", {
      command: "ls -la",
      cwd: "/tmp",
    });
    expect(res.language).toBe("bash");
    expect(res.label).toBe("Bash");
    expect(res.cwd).toBe("/tmp");
  });

  test("falls back to formatted JSON for arbitrary objects", () => {
    const res = parseToolInputDetails("web_search", { query: "iris" });
    expect(res.language).toBe("json");
    expect(res.code).toContain('"query": "iris"');
  });
});
