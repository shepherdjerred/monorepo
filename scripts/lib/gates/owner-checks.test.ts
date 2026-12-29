import { describe, expect, test } from "vitest";
import { isOwnerBrowserTask, ownerChecks } from "./owner-checks.ts";

const delivery = {
  directory: "packages/delivery",
  name: "@shepherdjerred/delivery",
  scripts: new Set(["test:e2e", "test:e2e:filters"]),
};
const filterTask = "@shepherdjerred/delivery#test:e2e:filters";
const artifacts = {
  directory: "packages/artifacts",
  name: "@shepherdjerred/artifacts",
  scripts: new Set(["test:e2e", "test:e2e:keyboard"]),
};
const task = "@shepherdjerred/artifacts#test:e2e:keyboard";
const app = "packages/artifacts/src/client/app.tsx";

describe("Delivery filter checks", () => {
  test.each([
    "packages/delivery/src/client/routes/list-filters.ts",
    "packages/delivery/src/client/routes/activity/index.tsx",
    "packages/delivery/e2e/overview.spec.ts",
    "packages/delivery/e2e/trpc.ts",
    "packages/delivery/scripts/run-playwright.ts",
    "packages/delivery/playwright.config.ts",
    "packages/console-ui/src/components/data/filter-bar.tsx",
    "packages/console-ui/src/components/pickers/combobox.tsx",
  ])("checks the release harness for %s", (file) => {
    expect(ownerChecks([file], [delivery])).toEqual([filterTask]);
  });

  test("skips unrelated files, test helpers outside the harness and declarations", () => {
    expect(
      ownerChecks(
        [
          "packages/delivery/src/client/routes/test.test.tsx",
          "packages/delivery/src/client/routes/route.d.ts",
          "packages/delivery/src/client/routes-old/index.tsx",
          "packages/delivery/src/client/routes/__tests__/route.ts",
          "packages/delivery/src/server/filters.ts",
          "packages/delivery/e2e/lists.model.spec.ts",
          "packages/console-ui/src/components/pickers/combobox.test.tsx",
        ],
        [delivery],
      ),
    ).toEqual([]);
  });

  test("selects both affected owners once and checks their script registrations", () => {
    const files = [
      app,
      "packages/delivery/e2e/lists.spec.ts",
      "packages/delivery/e2e/pipelines.spec.ts",
    ];
    expect(ownerChecks(files, [delivery, artifacts])).toEqual([
      task,
      filterTask,
    ]);
    expect(
      ownerChecks(files, [{ ...delivery, scripts: new Set(["test:e2e"]) }]),
    ).toEqual([]);
    expect(ownerChecks(files, [{ ...delivery, name: "other" }])).toEqual([]);
    expect(isOwnerBrowserTask(filterTask)).toBe(true);
    expect(isOwnerBrowserTask(task)).toBe(true);
    expect(isOwnerBrowserTask("other#test:e2e:filters")).toBe(false);
    expect(isOwnerBrowserTask("@shepherdjerred/media#build")).toBe(false);
  });
});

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
