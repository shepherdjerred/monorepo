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

test("the Mail owner checks outbox paging once for relevant changes", () => {
  const mail = {
    name: "@shepherdjerred/mail",
    directory: "packages/mail",
    scripts: new Set(["test:browser", "test:browser:outbox"]),
  };
  const outbox = `${mail.name}#test:browser:outbox`;
  const client = `${mail.directory}/src/client`;
  const files = [
    `${client}/outbox-page.tsx`,
    `${client}/outbox-table.tsx`,
    `${client}/outbox-paging.ts`,
    `${client}/outbox-search.ts`,
    `${client}/shell.tsx`,
    `${client}/router.tsx`,
    `${client}/router.browser.test.tsx`,
    `${mail.directory}/vitest.browser.config.ts`,
  ];
  for (const file of files) {
    expect(ownerChecks([file], [mail]), file).toEqual([outbox]);
  }
  expect(isOwnerBrowserTask(outbox)).toBe(true);
  expect(ownerChecks(files, [mail])).toEqual([outbox]);
  expect(
    ownerChecks(files, [{ ...mail, scripts: new Set(["test:browser"]) }]),
  ).toEqual([]);
  expect(ownerChecks(files, [])).toEqual([]);
  expect(
    ownerChecks(
      [
        `${client}/outbox-paging.test.ts`,
        `${client}/outbox.d.ts`,
        `${mail.directory}/src/server/router.ts`,
        "packages/mailbox/src/client/outbox-table.tsx",
      ],
      [mail],
    ),
  ).toEqual([]);
});

describe("Hub Home and Flags Review", () => {
  const hub = {
    name: "@shepherdjerred/alert-dashboard",
    directory: "packages/alert-dashboard",
    scripts: new Set(["test:e2e", "test:e2e:home"]),
  };
  const flags = {
    name: "@shepherdjerred/flags",
    directory: "packages/flags",
    scripts: new Set(["test:browser", "test:browser:review"]),
  };
  const home = `${hub.name}#test:e2e:home`;
  const review = `${flags.name}#test:browser:review`;
  const workspaces = [flags, hub];

  test.each([
    "src/client/home-page.tsx",
    "src/client/shell.tsx",
    "src/client/periodic-table/periodic-table-section.tsx",
    "src/styles/primitives.css",
    "src/modules/tracker/client.tsx",
    "e2e/home-checks.txt",
    "e2e/volume.spec.ts",
  ])("checks Home for %s", (file) => {
    expect(ownerChecks([`${hub.directory}/${file}`], workspaces)).toEqual([
      home,
    ]);
  });

  test.each([
    "src/client/styles.css",
    "src/client/app-harness.test-support.tsx",
    "src/client/views/review-page.tsx",
    "src/client/views/review.browser.test.tsx",
    "vitest.browser.config.ts",
  ])("checks Review for %s", (file) => {
    expect(ownerChecks([`${flags.directory}/${file}`], workspaces)).toEqual([
      review,
    ]);
  });

  test("keeps unrelated changes out of both browser harnesses", () => {
    expect(
      ownerChecks(
        [
          "packages/alert-dashboard/src/client/periodic-table/specs.test.ts",
          "packages/alert-dashboard/src/client/periodic-table/model.d.ts",
          "packages/alert-dashboard/src/client/periodic-table-next/table.tsx",
          "packages/alert-dashboard/src/client/ops/query-state.ts",
          "packages/alert-dashboard/src/server/index.ts",
          "packages/flags/src/client/views/usage.browser.test.tsx",
          "packages/flags/src/client/flags.d.ts",
          "packages/flags/src/client/views/model.test.ts",
          "packages/flags/src/store.ts",
          "packages/flags/src/client/README.md",
          "packages/feature-flags/src/client/app.ts",
        ],
        workspaces,
      ),
    ).toEqual([]);
  });

  test("each browser runs once and only when its focused command exists", () => {
    const files = [
      "packages/alert-dashboard/src/client/home-page.tsx",
      "packages/alert-dashboard/src/styles/tables.css",
      "packages/flags/src/client/styles.css",
      "packages/flags/src/client/views/review.browser.test.tsx",
    ];
    expect(ownerChecks(files, workspaces)).toEqual([home, review]);
    expect(isOwnerBrowserTask(home)).toBe(true);
    expect(isOwnerBrowserTask(review)).toBe(true);
    expect(
      ownerChecks(files, [
        { ...hub, scripts: new Set(["test:e2e"]) },
        { ...flags, scripts: new Set(["test:browser"]) },
      ]),
    ).toEqual([]);
  });
});
