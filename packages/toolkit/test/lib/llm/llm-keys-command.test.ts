import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { VirtualKeysDesiredStateSchema } from "@shepherdjerred/llm-policy/schema";
import type {
  SecretItem,
  SecretVault,
} from "@shepherdjerred/llm-policy/virtual-keys";
import { handleKeys, type KeysCommandDeps } from "#commands/llm-quotas.ts";
import { DEFAULT_GATEWAY_ADMIN_URL } from "#lib/llm/proxy-env.ts";

const PATHS = {
  home: "/nonexistent",
  root: "/nonexistent",
  configFile: "/nonexistent/config.json",
  caCert: "/nonexistent/ca.pem",
  caBundle: "/nonexistent/ca-bundle.pem",
};
const SECRET = "gw_fixture-secret";
const limits = {
  daily: { softUsd: 1, hardUsd: 3 },
  monthly: { softUsd: 5, hardUsd: 12 },
};
const desired = VirtualKeysDesiredStateSchema.parse({
  sharedBudgets: [{ scope: "all", budgets: limits }],
  keys: [
    {
      name: "worker",
      workload: "worker",
      owner: "jerred",
      description: "A worker",
      providers: ["openai"],
      models: ["gpt-6-luna"],
      rpmLimit: 30,
      tpmLimit: 1000,
      budgets: limits,
      onePassword: { item: "worker-llm-gateway", field: "KEY" },
    },
  ],
  legacyKeys: [{ name: "shared", reason: "still in use" }],
});
const oldKey = {
  id: "old",
  name: "old",
  workload: "old",
  owner: "jerred",
  allowed_providers: [],
  allowed_models: [],
  rpm_limit: null,
  tpm_limit: null,
  enabled: true,
};

type Reply = {
  readonly status?: number;
  readonly headers?: Record<string, string>;
  readonly body: unknown;
};
type Override = (call: string) => Reply | Error | undefined;

/** A gateway that remembers its keys. */
function setup(
  options: {
    readonly keys?: readonly object[];
    /** An answer that replaces the gateway's own, after it did the work. */
    readonly override?: Override;
    /** An answer given instead of doing the work. */
    readonly refuse?: Override;
    readonly vault?: Partial<SecretVault>;
  } = {},
) {
  const calls: { call: string; body: unknown }[] = [];
  const keys: object[] = [...(options.keys ?? [])];
  const audit: object[] = [];
  const stored: SecretItem[] = [];
  const lines: string[] = [];
  const waits: number[] = [];
  const answer = (call: string, actor: string | null): unknown => {
    if (call === "GET /keys") return keys;
    if (call.startsWith("GET /audit-log?")) return audit;
    if (call === "POST /keys") {
      keys.push({ ...oldKey, id: "new", name: "worker" });
      audit.push({
        actor,
        action: "create",
        resource_id: "new",
        diff: { before: null, after: { name: "worker" } },
      });
      return { key: { id: "new" }, plaintext_key: SECRET };
    }
    return [];
  };
  const deps: KeysCommandDeps = {
    desired,
    env: {},
    adminToken: "admin-fixture",
    stdout: (line) => {
      lines.push(line);
    },
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    paths: PATHS,
    fetchImpl: (url, init) => {
      const base = `${DEFAULT_GATEWAY_ADMIN_URL}/admin/v1`;
      expect(url.startsWith(base)).toBe(true);
      expect(init.redirect).toBe("error");
      const call = `${init.method ?? ""} ${url.slice(base.length)}`;
      calls.push({
        call,
        body: typeof init.body === "string" ? JSON.parse(init.body) : null,
      });
      const refused = options.refuse?.(call);
      const actor = new Headers(init.headers).get("x-llm-admin-actor");
      const fallback = refused === undefined ? answer(call, actor) : undefined;
      const reply = refused ?? options.override?.(call) ?? { body: fallback };
      return reply instanceof Error
        ? Promise.reject(reply)
        : Promise.resolve(
            Response.json(reply.body, {
              status: reply.status ?? 200,
              headers: reply.headers ?? {},
            }),
          );
    },
    openVault: () =>
      Promise.resolve({
        itemNames: () => Promise.resolve(new Set<string>()),
        createItem: (item) => {
          stored.push(item);
          return Promise.resolve("item1");
        },
        ...options.vault,
      }),
  };
  const writes = () =>
    calls.map((entry) => entry.call).filter((call) => !call.startsWith("GET "));
  return { calls, deps, lines, stored, waits, writes };
}

/** Everything a person or a log could see from a failed run. */
async function failure(
  run: ReturnType<typeof setup>,
  args: string[] = ["reconcile"],
): Promise<string> {
  const consoleSpies = (["log", "error", "warn"] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(vi.fn()),
  );
  let error: unknown = null;
  try {
    await handleKeys(args, run.deps);
  } catch (error_) {
    error = error_;
  }
  expect(error).toBeInstanceOf(Error);
  const seen = [
    Bun.inspect(error),
    ...run.lines,
    ...consoleSpies.map((spy) => Bun.inspect(spy.mock.calls)),
  ].join("\n");
  expect(seen).not.toContain(SECRET);
  expect(seen).not.toContain("admin-fixture");
  return error instanceof Error ? error.message : "";
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("plan is the default, only reads, and lists undeclared keys", async () => {
  const run = setup({ keys: [oldKey] });
  await handleKeys([], run.deps);
  expect(run.writes()).toEqual([]);
  expect(run.lines.join("\n")).toContain("Keys to create (1)\n  worker:");
  expect(run.lines.join("\n")).toContain(
    "left as they are (1)\n  key old (old), ENABLED, last used never",
  );
});

test("reconcile caps a new key before its secret is stored, and prints no secret", async () => {
  const run = setup({ keys: [oldKey] });
  await handleKeys(["reconcile"], run.deps);
  expect(run.writes()).toEqual([
    "PUT /shared-budgets",
    "PUT /shared-budgets",
    "POST /keys",
    "PUT /budgets",
    "PUT /budgets",
  ]);
  expect(run.stored).toMatchObject([
    { title: "worker-llm-gateway", field: "KEY", secret: SECRET },
  ]);
  expect(run.lines.join("\n")).not.toContain(SECRET);
});

test("a new key gets only the budget periods it declares", async () => {
  const run = setup();
  const keys = desired.keys.map((key) => ({
    ...key,
    budgets: { monthly: limits.monthly },
  }));
  await handleKeys(["reconcile"], {
    ...run.deps,
    desired: { sharedBudgets: [], keys, legacyKeys: [] },
  });
  expect(run.writes()).toEqual(["POST /keys", "PUT /budgets"]);
  expect(
    run.calls.find((entry) => entry.call === "PUT /budgets")?.body,
  ).toMatchObject({ period: "monthly", hard_limit_usd: 12 });
});

test("an updated key gets only its changed settings", async () => {
  const run = setup({
    keys: [
      {
        ...oldKey,
        id: "k1",
        name: "worker",
        workload: "worker",
        description: "A worker",
        allowed_providers: ["openai"],
        allowed_models: ["gpt-6-luna"],
        tpm_limit: 1000,
      },
    ],
  });
  await handleKeys(["reconcile", "--only", "worker"], run.deps);
  expect(run.writes()).toEqual([
    "PATCH /keys/k1",
    "PUT /budgets",
    "PUT /budgets",
  ]);
  expect(
    run.calls.find((entry) => entry.call === "PATCH /keys/k1")?.body,
  ).toEqual({ rpm_limit: 30 });
});

test("a failed 1Password write disables the new key", async () => {
  const run = setup({
    vault: { createItem: () => Promise.reject(new Error("op refused")) },
  });
  const message = await failure(run);
  expect(run.calls.at(-1)).toEqual({
    call: "POST /keys/new/toggle",
    body: { enabled: false },
  });
  expect(message).toContain("op refused");
  expect(message).toContain("The key (new) is disabled");
});

test("a failed budget disables the new key and stores no secret", async () => {
  const run = setup({
    override: (call) =>
      call === "PUT /budgets" ? { status: 500, body: "no" } : undefined,
  });
  expect(await failure(run)).toContain("The key (new) is disabled");
  expect(run.stored).toEqual([]);
});

test.each<[string, Reply | Error]>([
  ["is lost", new Error("connection reset")],
  ["is unreadable", { body: { secret: SECRET } }],
])("a key whose create answer %s is found and disabled", async (_, reply) => {
  const run = setup({
    override: (call) => (call === "POST /keys" ? reply : undefined),
  });
  expect(await failure(run)).toContain("The key (new) is disabled");
  expect(run.writes().at(-1)).toBe("POST /keys/new/toggle");
});

// Two runs overlap: this one planned to create a key that the other one then made.
test.each<[string, Reply | Error, string]>([
  [
    "refused",
    { status: 400, body: "duplicate record" },
    "this run made no key and disabled none",
  ],
  [
    "lost",
    new Error("connection reset"),
    "Nothing was disabled. A key named worker (theirs) exists",
  ],
  [
    "answered with 500",
    { status: 500, body: "storage" },
    "Nothing was disabled. A key named worker (theirs) exists",
  ],
])(
  "another run's key stays enabled when the create is %s",
  async (_, reply, expected) => {
    const theirs = { ...oldKey, id: "theirs", name: "worker" };
    let raced = false;
    const run = setup({
      refuse: (call) => {
        if (call === "POST /keys") {
          raced = true;
          return reply;
        }
        if (raced && call === "GET /keys") return { body: [theirs] };
        return raced && call.startsWith("GET /audit-log?")
          ? {
              body: [
                {
                  actor: "toolkit-llm-keys/another-run",
                  action: "create",
                  resource_id: "theirs",
                  diff: { before: null, after: { name: "worker" } },
                },
              ],
            }
          : undefined;
      },
    });
    expect(await failure(run)).toContain(expected);
    expect(run.writes().filter((call) => call.includes("toggle"))).toEqual([]);
  },
);

test("a create that never arrived is not called live", async () => {
  const run = setup({
    refuse: (call) =>
      call === "POST /keys" ? new Error("connection refused") : undefined,
  });
  expect(await failure(run)).toContain("No key named worker exists now");
  expect(run.writes().at(-1)).toBe("POST /keys");
});

test("a key that cannot be disabled is called live", async () => {
  const run = setup({
    vault: { createItem: () => Promise.reject(new Error("op refused")) },
    override: (call) =>
      call.endsWith("/toggle") ? { status: 503, body: "down" } : undefined,
  });
  expect(await failure(run)).toContain("IT MAY STILL BE LIVE: key new");
});

test("an existing 1Password item stops the run before any change", async () => {
  const run = setup({
    vault: {
      itemNames: () => Promise.resolve(new Set(["worker-llm-gateway"])),
    },
  });
  expect(await failure(run)).toContain("Nothing was changed");
  expect(run.writes()).toEqual([]);
});

test("prune shows the exact list, then deletes only that list", async () => {
  const shown = setup({ keys: [oldKey] });
  await handleKeys(["reconcile", "--prune"], shown.deps);
  expect(shown.writes()).toEqual([]);
  expect(shown.lines[0]).toContain("key old (old), ENABLED");
  const code = shown.lines[1]?.split(" ").at(-1) ?? "";

  const changed = setup({ keys: [oldKey, { ...oldKey, id: "b", name: "b" }] });
  expect(
    await failure(changed, ["reconcile", "--prune", "--confirm", code]),
  ).toContain("Nothing was deleted");
  expect(changed.writes()).toEqual([]);

  const same = setup({ keys: [oldKey] });
  await handleKeys(["reconcile", "--prune", "--confirm", code], same.deps);
  expect(same.writes()).toEqual(["DELETE /keys/old"]);
});

test("prune --only deletes the named key and leaves the other undeclared keys", async () => {
  const keys = [oldKey, { ...oldKey, id: "b", name: "b" }];
  const shown = setup({ keys });
  await handleKeys(["reconcile", "--prune", "--only", "old"], shown.deps);
  expect(shown.lines.join("\n")).not.toContain("key b");
  expect(shown.lines.at(-1)).toContain("--prune --only old --confirm ");
  const code = shown.lines.at(-1)?.split(" ").at(-1) ?? "";

  // The code covers this list only, not every undeclared key.
  const all = setup({ keys });
  await failure(all, ["reconcile", "--prune", "--confirm", code]);
  expect(all.writes()).toEqual([]);

  const confirm = ["reconcile", "--prune", "--confirm", code, "--only"];
  const run = setup({ keys });
  await handleKeys([...confirm, "old"], run.deps);
  expect(run.writes()).toEqual(["DELETE /keys/old"]);

  const missing = setup({ keys });
  expect(await failure(missing, [...confirm, "gone"])).toContain("gone");
  expect(missing.writes()).toEqual([]);
});

test("a legacy key is named by plan and prune, and prune never deletes it", async () => {
  const shared = { ...oldKey, id: "s", name: "shared" };
  const line = "shared (s), ENABLED: still in use";
  const planned = setup({ keys: [shared] });
  await handleKeys(["plan"], planned.deps);
  expect(planned.lines.join("\n")).toContain(line);

  const alone = setup({ keys: [shared] });
  await handleKeys(["reconcile", "--prune", "--confirm", "x"], alone.deps);
  expect(alone.lines.join("\n")).toContain(line);
  expect(alone.writes()).toEqual([]);

  const shown = setup({ keys: [shared, oldKey] });
  await handleKeys(["reconcile", "--prune"], shown.deps);
  const code = shown.lines.at(-1)?.split(" ").at(-1) ?? "";
  const run = setup({ keys: [shared, oldKey] });
  await handleKeys(["reconcile", "--prune", "--confirm", code], run.deps);
  expect(run.writes()).toEqual(["DELETE /keys/old"]);
});

test("an untrusted admin URL gets no request", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "llm-keys-"));
  const configFile = path.join(directory, "config.json");
  await Bun.write(
    configFile,
    JSON.stringify({
      enabled: true,
      proxyUrl: "http://proxy.example:8080",
      adminUrl: "https://gateway.example",
    }),
  );
  const run = setup();
  const deps = { ...run.deps, paths: { ...PATHS, configFile } };
  expect(await failure({ ...run, deps })).toContain("Refusing to send");
  await rm(directory, { recursive: true });
  expect(run.calls).toEqual([]);
});

test.each([
  ["plan", "--prune"],
  ["reconcile", "--confirm", "x"],
  ["reconcile", "--prune", "--only", "worker"],
  ["reconcile", "--prune", "--only", "shared"],
  ["reconcile", "--only", "missing"],
  ["rotate"],
])("refuses %s %s", async (...args) => {
  const run = setup();
  await failure(run, args);
  expect(run.calls).toEqual([]);
});

const live = {
  ...oldKey,
  id: "k1",
  name: "worker",
  workload: "worker",
  description: "A worker",
  allowed_providers: ["openai"],
  allowed_models: ["gpt-6-luna"],
  rpm_limit: 30,
  tpm_limit: 1000,
};

test.each([
  ["named when its item is missing", live, [], true],
  ["not named when its item exists", live, ["worker-llm-gateway"], false],
  [
    "neither named nor created again when it is disabled",
    { ...live, enabled: false, revoked_at: "2026-12-20T00:00:00Z" },
    [],
    false,
  ],
])("a live declared key is %s", async (_, key, items, reported) => {
  const run = setup({
    keys: [key],
    vault: { itemNames: () => Promise.resolve(new Set(items)) },
  });
  await handleKeys(["reconcile", "--only", "worker"], run.deps);
  expect(
    run.lines.some((line) => line.startsWith("NO SECRET: key worker")),
  ).toBe(reported);
  // Report only: the budgets are ordinary drift, and the key is left alone.
  expect(run.writes()).toEqual(["PUT /budgets", "PUT /budgets"]);
});

describe("a blocked key", () => {
  const [ready] = desired.keys;
  if (ready === undefined) throw new Error("fixture has no key");
  const waiting = {
    ...ready,
    name: "waiting",
    onePassword: { item: "waiting-llm-gateway", field: "KEY" },
    cutoverBlocker: "It needs a budget",
  };
  const mixed = {
    sharedBudgets: [],
    keys: [waiting, ready],
    legacyKeys: [],
  };

  test.each([
    ["does not exist", []],
    [
      "differs from its declaration",
      [{ ...live, id: "w1", name: "waiting", rpm_limit: 1 }],
    ],
  ])(
    "that %s is named and skipped, and the ready keys go on",
    async (_, keys) => {
      const run = setup({ keys });
      await handleKeys(["reconcile"], { ...run.deps, desired: mixed });
      expect(run.writes()).toEqual([
        "POST /keys",
        "PUT /budgets",
        "PUT /budgets",
      ]);
      expect(run.stored.map((item) => item.title)).toEqual([
        "worker-llm-gateway",
      ]);
      expect(run.lines[0]).toContain("Keys to create (1)\n  worker:");
      expect(run.lines[0]).toContain(
        "neither created nor changed (1)\n  waiting: It needs a budget",
      );
    },
  );

  test("is refused when --only names it", async () => {
    const run = setup();
    const deps = { ...run.deps, desired: mixed };
    expect(
      await failure({ ...run, deps }, ["reconcile", "--only", "waiting"]),
    ).toContain("Nothing was changed. waiting is blocked");
    expect(run.calls).toEqual([]);
  });
});

describe("a list that the gateway does not return", () => {
  const busy = {
    status: 503,
    headers: { "retry-after": "7" },
    body: { error: { code: "busy", message: "reports are busy" } },
  };
  const LISTS = ["GET /keys", "GET /budgets", "GET /shared-budgets"];

  test("is read again after the wait that a busy gateway asks for", async () => {
    let refusals = 0;
    const run = setup({
      keys: [live],
      refuse: (call) => {
        if (call === "GET /keys") refusals += 1;
        return call === "GET /keys" && refusals <= 2 ? busy : undefined;
      },
    });
    await handleKeys(["plan"], run.deps);
    expect(run.waits).toEqual([7000, 7000]);
    expect(run.lines.join("\n")).not.toContain("Keys to create");
  });

  test.each(LISTS)("stops reconcile when %s stays busy", async (list) => {
    const run = setup({
      refuse: (call) => (call === list ? busy : undefined),
    });
    const message = await failure(run);
    expect(message).toContain("Nothing was changed");
    expect(message).toContain("busy");
    expect(run.waits).toEqual([7000, 7000, 7000]);
    expect(run.writes()).toEqual([]);
    expect(run.stored).toEqual([]);
  });

  test.each<[string, Reply | Error]>([
    ["times out", { status: 504, body: { error: { code: "timed_out" } } }],
    ["has another 503", { status: 503, body: "upstream" }],
    ["is not a list", { body: { keys: [] } }],
    ["has an incomplete key", { body: [live, { id: "k2" }] }],
    ["is lost", new Error("connection reset")],
  ])("stops plan, reconcile and prune at once when it %s", async (_, reply) => {
    for (const args of [
      ["plan"],
      ["reconcile"],
      ["reconcile", "--prune", "--confirm", "x"],
    ]) {
      const run = setup({
        refuse: (call) => (call === "GET /keys" ? reply : undefined),
      });
      expect(await failure(run, args)).toContain("Nothing was changed");
      expect(run.waits).toEqual([]);
      expect(run.writes()).toEqual([]);
      expect(run.lines).toEqual([]);
    }
  });

  test("does not make a busy write run twice", async () => {
    const run = setup({
      refuse: (call) => (call === "PUT /shared-budgets" ? busy : undefined),
    });
    await failure(run);
    expect(run.writes()).toEqual(["PUT /shared-budgets"]);
    expect(run.waits).toEqual([]);
  });
});
