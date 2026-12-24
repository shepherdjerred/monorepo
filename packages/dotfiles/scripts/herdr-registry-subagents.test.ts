import path from "node:path";
import { expect, test } from "vitest";
import {
  REGISTRY_LIST_ARGS,
  continueHcBranch,
  registryAgentItems,
  registrySubagents,
} from "../private_dot_config/herdr-app/mods/my-agents/registry-subagents.js";

const root = {
  key: "claude-code:root",
  name: "claude-code",
  status: "active",
  parentKey: null,
  hcAddress: "t12n",
  lastHeartbeatAt: "2026-12-16T20:00:00.000Z",
};

const copiedChild = {
  key: "claude-code:explore",
  name: "Explore",
  status: "active",
  parentKey: "claude-code:root",
  hcAddress: "t12n",
  lastHeartbeatAt: "2026-12-16T20:01:00.000Z",
};

test("registry list args are flags toolkit agent ls already accepts", async () => {
  const cli = await Bun.file(
    path.join(import.meta.dirname, "../../toolkit/src/commands/agent/help.ts"),
  ).text();
  const help = /ls \[--active\][^\n]*/u.exec(cli)?.[0] ?? "";
  for (const flag of ["--active", "--json", "--limit"]) {
    expect(help).toContain(flag);
    expect(REGISTRY_LIST_ARGS).toContain(flag);
  }
  expect(REGISTRY_LIST_ARGS).toEqual([
    "agent",
    "ls",
    "--active",
    "--json",
    "--limit",
    "200",
  ]);
  const contract = await Bun.file(
    path.join(
      import.meta.dirname,
      "../../agent-identity/src/registry-contract.ts",
    ),
  ).text();
  const schema = await Bun.file(
    path.join(import.meta.dirname, "../../agent-identity/src/schema.ts"),
  ).text();
  expect(contract).toMatch(
    /limit: z\.number\(\)\.int\(\)\.min\(1\)\.max\(200\)/,
  );
  expect(`${contract}\n${schema}`).toContain(
    "parentKey: z.string().nullable()",
  );
  expect(`${contract}\n${schema}`).toContain(
    "hcAddress: z.string().nullable()",
  );
});

test("reads the list payload's items and rejects an unusable body", () => {
  expect(registryAgentItems({ items: [root], total: 1 })).toEqual([root]);
  expect(registryAgentItems([copiedChild])).toEqual([copiedChild]);
  expect(registryAgentItems({ items: "no" })).toBeNull();
  expect(registryAgentItems(null)).toBeNull();
  expect(registryAgentItems("[]")).toBeNull();
});

test("shows registry children of the root on that terminal", () => {
  const rows = registrySubagents(
    "t12n",
    [
      root,
      copiedChild,
      {
        key: "codex:review",
        name: "review",
        status: "blocked",
        parentKey: "claude-code:root",
        hcAddress: "t12n",
      },
      {
        key: "claude-code:other-root",
        name: "claude-code",
        status: "idle",
        parentKey: null,
        hcAddress: "karpathy/t108",
      },
      {
        key: "claude-code:elsewhere",
        name: "elsewhere",
        status: "active",
        parentKey: "claude-code:other-root",
        hcAddress: "karpathy/t108",
      },
    ],
    [],
  );
  expect(rows.map((row) => row.key)).toEqual([
    "codex:review",
    "claude-code:explore",
  ]);
  expect(rows[0]).toMatchObject({
    name: "review",
    status: "blocked",
    herdrStatus: "blocked",
    hcAddress: "t12n",
  });
  expect(rows[1]).toMatchObject({
    name: "Explore",
    status: "active",
    herdrStatus: "working",
  });
});

test("skips a child tree() already shows and keeps a copied parent address", () => {
  const hcChild = {
    key: "claude-code:hc-child",
    name: "shell",
    status: "idle",
    parentKey: "claude-code:root",
    hcAddress: "t12n/child",
  };
  const rows = registrySubagents(
    "t12n",
    [root, copiedChild, hcChild],
    new Set(["t12n/child"]),
  );
  expect(rows.map((row) => row.key)).toEqual(["claude-code:explore"]);
});

test("recursively includes grandchildren with tree lines and model hints, omitting stopped agents and terminals with no root", () => {
  expect(
    registrySubagents(
      "t12n",
      [
        root,
        { ...copiedChild, model: "claude-sonnet-4-6" },
        {
          key: "claude-code:done",
          name: "done",
          status: "ended",
          parentKey: "claude-code:root",
          hcAddress: "t12n",
        },
        {
          key: "claude-code:stale",
          name: "stale",
          status: "stale",
          parentKey: "claude-code:root",
          hcAddress: "t12n",
        },
        {
          key: "claude-code:nested",
          name: "nested",
          status: "active",
          model: "claude-haiku-4-5",
          parentKey: "claude-code:explore",
          hcAddress: "t12n",
        },
        {
          key: "claude-code:nameless",
          name: "  ",
          status: "idle",
          parentKey: "claude-code:root",
          hcAddress: null,
        },
      ],
      [],
    ).map((row) => ({
      key: row.key,
      name: row.name,
      status: row.status,
      depth: row.depth,
      model: row.model,
      lines: row.lines,
    })),
  ).toEqual([
    {
      key: "claude-code:explore",
      name: "Explore",
      status: "active",
      depth: 1,
      model: "claude-sonnet-4-6",
      lines: ["├"],
    },
    {
      key: "claude-code:nested",
      name: "nested",
      status: "active",
      depth: 2,
      model: "claude-haiku-4-5",
      lines: ["│", "└"],
    },
    {
      key: "claude-code:nameless",
      name: "claude-code:nameless",
      status: "idle",
      depth: 1,
      model: null,
      lines: ["└"],
    },
  ]);

  expect(
    registrySubagents(
      "t9",
      [
        {
          key: "codex:child-terminal",
          name: "codex",
          status: "active",
          parentKey: "codex:parent",
          hcAddress: "t9",
        },
      ],
      [],
    ),
  ).toEqual([]);
});

test("picks the latest root on one address, then the smaller key", () => {
  const older = {
    ...root,
    key: "claude-code:old",
    lastHeartbeatAt: "2026-12-16T19:00:00.000Z",
  };
  const newer = {
    ...root,
    key: "claude-code:new",
    lastHeartbeatAt: "2026-12-16T21:00:00.000Z",
  };
  const rows = registrySubagents(
    "t12n",
    [
      older,
      newer,
      {
        ...copiedChild,
        parentKey: "claude-code:old",
        name: "old-child",
      },
      {
        ...copiedChild,
        key: "claude-code:new-child",
        parentKey: "claude-code:new",
        name: "new-child",
      },
    ],
    [],
  );
  expect(rows.map((row) => row.key)).toEqual(["claude-code:new-child"]);

  const tie = registrySubagents(
    "t12n",
    [
      { ...root, key: "claude-code:b" },
      { ...root, key: "claude-code:a" },
      {
        ...copiedChild,
        key: "claude-code:from-a",
        parentKey: "claude-code:a",
        name: "from-a",
      },
      {
        ...copiedChild,
        key: "claude-code:from-b",
        parentKey: "claude-code:b",
        name: "from-b",
      },
    ],
    [],
  );
  expect(tie.map((row) => row.key)).toEqual(["claude-code:from-a"]);
});

test("opens the last hc branch when registry rows follow it", () => {
  const opened = continueHcBranch([
    { t: "a", lines: ["├"] },
    { t: "c", lines: ["│", "└"] },
    { t: "b", lines: ["└"] },
    { t: "d", lines: ["", "└"] },
  ]);
  expect(opened.map((row) => row.lines)).toEqual([
    ["├"],
    ["│", "└"],
    ["├"],
    ["│", "└"],
  ]);
  expect(continueHcBranch([])).toEqual([]);
});

test("my-agents polls the registry off the render path and does not focus a registry row", async () => {
  const main = await Bun.file(
    path.join(
      import.meta.dirname,
      "../private_dot_config/herdr-app/mods/my-agents/main.js",
    ),
  ).text();
  expect(main).toContain('from "./registry-subagents.js"');
  expect(main).toContain("registrySubagents(");
  expect(main).toContain('exec("toolkit", REGISTRY_LIST_ARGS)');
  const checkAt = main.indexOf("if (checking()) return;");
  const pollAt = main.indexOf("this.pollRegistry(cx)");
  expect(checkAt).toBeGreaterThan(0);
  expect(pollAt).toBeGreaterThan(checkAt);
  const click = main.slice(
    main.indexOf("if (registry) {"),
    main.indexOf("if (hasPane)"),
  );
  expect(click).toContain("write_to_clipboard(registry.key)");
  expect(click).toContain("return;");
  expect(click).not.toContain("pane.focus");
});
