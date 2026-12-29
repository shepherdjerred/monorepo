import { describe, expect, test } from "vitest";
import { ownerChecks } from "./owner-checks.ts";

const artifacts = {
  directory: "packages/artifacts",
  name: "@shepherdjerred/artifacts",
  scripts: new Set(["test:e2e", "test:e2e:keyboard"]),
};
const task = "@shepherdjerred/artifacts#test:e2e:keyboard";
const app = "packages/artifacts/src/client/app.tsx";

describe("Artifacts keyboard checks", () => {
  test.each([
    "src/client/app.tsx",
    "src/client/pages/focused-view.tsx",
    "src/client/shell/shortcuts.ts",
    "e2e/canvas.desktop.spec.ts",
    "e2e/improvements.desktop.spec.ts",
    "e2e/review-keyboard.spec.ts",
    "e2e/shell.spec.ts",
  ])("checks the desktop subset for %s", (file) => {
    expect(ownerChecks([`packages/artifacts/${file}`], [artifacts])).toEqual([
      task,
    ]);
  });

  test("ignores unit tests, declarations, unrelated sources and suites", () => {
    const unrelated = [
      "packages/artifacts/src/client/pages/focused-state.test.ts",
      "packages/artifacts/src/client/shell/shortcuts.spec.tsx",
      "packages/artifacts/src/client/shell/__tests__/keys.ts",
      "packages/artifacts/src/client/shell/keys.d.ts",
      "packages/artifacts/src/client/pages/README.md",
      "packages/artifacts/src/client/pages-old/board.tsx",
      "packages/artifacts/src/client/viewers/image.tsx",
      "packages/artifacts/src/server/app.tsx",
      "packages/artifacts/e2e/review.spec.ts",
      "packages/other/src/client/pages/board.tsx",
    ];
    expect(ownerChecks(unrelated, [artifacts])).toEqual([]);
  });

  test("requires the registered workspace and its specific script", () => {
    expect(ownerChecks([app], [])).toEqual([]);
    expect(ownerChecks([app], [{ ...artifacts, name: "other" }])).toEqual([]);
    const scripts = new Set(["test:e2e"]);
    expect(ownerChecks([app], [{ ...artifacts, scripts }])).toEqual([]);
  });

  test("keeps the Media build and selects each owner only once", () => {
    const media = {
      directory: "packages/media",
      name: "@shepherdjerred/media",
      scripts: new Set(["build"]),
    };
    const files = [
      app,
      "packages/artifacts/e2e/shell.spec.ts",
      "packages/media/index.html",
      "packages/media/vite.config.ts",
    ];
    expect(ownerChecks(files, [artifacts, media])).toEqual([
      "@shepherdjerred/media#build",
      task,
    ]);
  });
});
