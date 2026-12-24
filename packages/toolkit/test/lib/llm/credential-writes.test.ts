import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  openSecretVault,
  runOp,
  type OpRequest,
  type OpRun,
} from "#lib/llm/credential-writes.ts";

const SECRET = "gw_fixture-secret";
const item = {
  title: "worker-llm-gateway",
  field: "LLM_GATEWAY_API_KEY",
  secret: SECRET,
  note: "a note",
};
const ok = (stdout: string) => Promise.resolve({ exit: 0, stdout, stderr: "" });

async function failureOf(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error("The work did not fail");
}

/** Stands in for the enrolled token, so the test never reads a real one. */
const credentials = {
  run: () => ok(`ops_${"x".repeat(200)}`),
  cache: null,
  lock: null,
  readLog: null,
  herdrCore: null,
  installedToolkit: null,
  platform: "darwin" as const,
  configPath: "/nonexistent/toolkit-config.toml",
};

function vaultWith(run: OpRun) {
  const requests: OpRequest[] = [];
  return {
    requests,
    vault: openSecretVault({
      credentials,
      run: (request) => {
        requests.push(request);
        return run(request);
      },
    }),
  };
}

test("the secret reaches op on standard input only, and is read back", async () => {
  const { requests, vault: opening } = vaultWith((request) =>
    ok(
      request.argv[0] === "read"
        ? `${SECRET}\n`
        : JSON.stringify({ id: "item1", title: item.title }),
    ),
  );
  const vault = await opening;
  expect(await vault.createItem(item)).toBe("item1");
  expect(requests.map((request) => request.argv.slice(0, 3))).toEqual([
    ["item", "create", "-"],
    ["read", "op://v64ocnykdqju4ui6j6pua56xw4/item1/LLM_GATEWAY_API_KEY"],
  ]);
  expect(JSON.stringify(requests.map((request) => request.argv))).not.toContain(
    SECRET,
  );
  expect(requests[0]?.stdin).toContain(SECRET);
});

test.each<[string, OpRun]>([
  [
    "a refused create",
    () => Promise.resolve({ exit: 1, stdout: SECRET, stderr: SECRET }),
  ],
  ["an unreadable answer", () => ok(SECRET)],
  [
    "a create that stored nothing",
    (request) =>
      ok(
        request.argv[0] === "read"
          ? ""
          : JSON.stringify({ id: "item1", title: item.title }),
      ),
  ],
])("%s fails without repeating the secret", async (_, run) => {
  const vault = await vaultWith(run).vault;
  const error = await failureOf(vault.createItem(item));
  expect(error).toBeInstanceOf(Error);
  expect(Bun.inspect(error)).not.toContain(SECRET);
  expect(Bun.inspect(error)).toContain(item.title);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// `op` ignores a template that arrives on a socket, and then creates nothing or an empty item.
test.skipIf(process.platform === "win32")(
  "op gets its input through a real pipe, and its exit code is kept",
  async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "fake-op-"));
    const fakeOp = path.join(directory, "op");
    await Bun.write(
      fakeOp,
      '#!/bin/sh\n[ -p /dev/stdin ] && echo "pipe args=$* input=$(cat)"\nexit 3\n',
    );
    await chmod(fakeOp, 0o755);
    vi.stubEnv("PATH", `${directory}:/usr/bin:/bin`);
    const result = await runOp({
      argv: ["item", "create", "-"],
      token: "ops_fixture",
      stdin: SECRET,
    });
    await rm(directory, { recursive: true });
    expect(result).toEqual({
      exit: 3,
      stdout: `pipe args=item create - input=${SECRET}\n`,
      stderr: "",
    });
  },
);
