import { expect, test } from "vitest";
import {
  HcRpcError,
  buildHeadlessSpaceEntry,
  createHeadlessSpaceIds,
  headlessSpaceLabels,
  registerHeadlessSpace,
  type HeadlessSpaceIds,
  type HcRpcClient,
} from "../bin/herdr-headless-space.ts";

const fixedIds: HeadlessSpaceIds = {
  spaceId: "sp00112233445566778899aabbccddeeff",
  tabId: "tb00112233445566778899aabbccddeeff",
  paneId: "p00112233445566778899aabbccddeeff",
};

test("createHeadlessSpaceIds generates Herdr-formatted space/tab/pane IDs", () => {
  const ids = createHeadlessSpaceIds();
  expect(ids.spaceId).toMatch(/^sp[0-9a-f]{32}$/);
  expect(ids.tabId).toMatch(/^tb[0-9a-f]{32}$/);
  expect(ids.paneId).toMatch(/^p[0-9a-f]{32}$/);
});

test("headlessSpaceLabels derives herdr.space, herdr.tab, and where labels", () => {
  expect(
    headlessSpaceLabels(fixedIds, {
      folder: "/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342",
      name: "INC-342: Merge queue backlog",
      tab: "INC-342 commander",
    }),
  ).toEqual({
    "herdr.space": fixedIds.spaceId,
    "herdr.tab": fixedIds.tabId,
    where: "INC-342: Merge queue backlog / INC-342 commander",
  });

  expect(
    headlessSpaceLabels(fixedIds, {
      folder: "/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342",
      name: null,
      tab: null,
    }),
  ).toEqual({
    "herdr.space": fixedIds.spaceId,
    "herdr.tab": fixedIds.tabId,
    where: "incident-inc-342 / 1",
  });
});

test("buildHeadlessSpaceEntry matches herdr-app doc schema with machine-local terminal ID", () => {
  const entry = buildHeadlessSpaceEntry({
    ids: fixedIds,
    folder: "/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342",
    name: "INC-342: Merge queue backlog",
    tab: "INC-342 commander",
    terminal: "karpathy/t1fp",
  });
  expect(entry).toEqual({
    folder: "/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342",
    id: fixedIds.spaceId,
    name: "INC-342: Merge queue backlog",
    tabs: [
      {
        id: fixedIds.tabId,
        name: "INC-342 commander",
        root: {
          children: [
            {
              content: { terminal: "t1fp" },
              id: fixedIds.paneId,
              type: "block",
            },
          ],
          id: fixedIds.tabId,
          type: "row",
        },
      },
    ],
  });
});

test("registerHeadlessSpace initializes empty docs, retries on CAS conflict, and is idempotent", async () => {
  let version = 0;
  let value: unknown = null;
  let setCalls = 0;
  const calls: { method: string; params: Record<string, unknown> }[] = [];

  const rpc: HcRpcClient = async (method, params) => {
    calls.push({ method, params });
    if (method === "doc.get") {
      return { value, version };
    }
    if (method === "doc.set") {
      setCalls += 1;
      if (setCalls === 1) {
        value = { extra: true, spaces: [] };
        version = 1;
        throw new HcRpcError("conflict", "conflict");
      }
      if (params["version"] !== version) {
        throw new HcRpcError("conflict", "conflict");
      }
      value = params["value"];
      version += 1;
      return { version };
    }
    throw new Error(`unexpected method ${method}`);
  };

  const first = await registerHeadlessSpace({
    rpc,
    machine: "karpathy",
    ids: fixedIds,
    folder: "/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342",
    name: "INC-342",
    tab: "INC-342 commander",
    terminal: "karpathy/t1fp",
  });
  expect(first).toEqual({
    spaceId: fixedIds.spaceId,
    version: 2,
    added: true,
  });
  expect(calls[0]).toEqual({
    method: "doc.get",
    params: { name: "herdr-app", on: "karpathy" },
  });
  expect(value).toMatchObject({ extra: true });
  expect(setCalls).toBe(2);

  const second = await registerHeadlessSpace({
    rpc,
    machine: "karpathy",
    ids: fixedIds,
    folder: "/Users/jerred/.herdr/worktrees/monorepo/incident-inc-342",
    name: "INC-342",
    tab: "INC-342 commander",
    terminal: "karpathy/t1fp",
  });
  expect(second).toEqual({
    spaceId: fixedIds.spaceId,
    version: 2,
    added: false,
  });
  expect(setCalls).toBe(2);
});

test("registerHeadlessSpace rejects malformed persisted docs without calling doc.set", async () => {
  for (const badDoc of ["corrupt", 42, [], { spaces: "not-an-array" }]) {
    let setCalls = 0;
    const rpc: HcRpcClient = async (method) => {
      if (method === "doc.get") return { value: badDoc, version: 5 };
      if (method === "doc.set") {
        setCalls += 1;
        return { version: 6 };
      }
      throw new Error(`unexpected ${method}`);
    };
    await expect(
      registerHeadlessSpace({
        rpc,
        ids: fixedIds,
        folder: "/repo",
        name: "INC-1",
        tab: null,
        terminal: "t1",
      }),
    ).rejects.toThrow(/herdr-app doc/);
    expect(setCalls).toBe(0);
  }
});
