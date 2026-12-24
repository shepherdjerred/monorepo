import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod/v4";
import { captureCommand } from "#activities/command-runner.ts";
import { resolveNodeBinary } from "./node-binary.ts";
import {
  NodeProbeOutputSchema,
  type PqProbeProtocol,
} from "#shared/pq-probe/types.ts";

const NODE_PROBE = new URL("node-probe.ts", import.meta.url).pathname;
const FIXTURE_SERVER = new URL(
  "fixtures/tls-fixture-server.ts",
  import.meta.url,
).pathname;

const PQ_GROUPS = "X25519MLKEM768:X25519";
const CLASSICAL_GROUPS = "X25519";

let scratch = "";
let keyPem = "";
let certPem = "";
const servers: { kill: () => void }[] = [];

async function startFixtureServer(
  mode: PqProbeProtocol,
  groups: string,
): Promise<number> {
  const child = Bun.spawn(
    [resolveNodeBinary(), FIXTURE_SERVER, mode, keyPem, certPem, groups],
    { stdout: "pipe", stderr: "inherit", env: Bun.env, windowsHide: true },
  );
  servers.push(child);
  const reader = child.stdout.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  return z
    .strictObject({ port: z.number() })
    .parse(JSON.parse(new TextDecoder().decode(value))).port;
}

async function probe(mode: PqProbeProtocol, port: number) {
  const { stdout, exitCode } = await captureCommand(
    [resolveNodeBinary(), NODE_PROBE, mode, "127.0.0.1", String(port)],
    { cwd: scratch },
  );
  expect(exitCode).toBe(0);
  return NodeProbeOutputSchema.parse(JSON.parse(stdout));
}

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "pq-probe-"));
  const keyPath = path.join(scratch, "tls.key");
  const certPath = path.join(scratch, "tls.crt");
  const openssl = Bun.spawn(
    [
      "openssl",
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=pq-probe-fixture",
    ],
    { stdout: "ignore", stderr: "pipe", env: Bun.env, windowsHide: true },
  );
  const [stderr, exitCode] = await Promise.all([
    new Response(openssl.stderr).text(),
    openssl.exited,
  ]);
  if (exitCode !== 0) throw new Error(`openssl req failed: ${stderr}`);
  keyPem = await Bun.file(keyPath).text();
  certPem = await Bun.file(certPath).text();
});

afterAll(async () => {
  for (const server of servers) server.kill();
  await rm(scratch, { recursive: true, force: true });
});

describe("node-probe against a local server", () => {
  const protocols: readonly PqProbeProtocol[] = [
    "tls",
    "smtp-starttls",
    "postgres-sslrequest",
  ];

  test.each(protocols)(
    "%s reports the hybrid group a post-quantum server selects",
    async (mode) => {
      const port = await startFixtureServer(mode, PQ_GROUPS);
      expect(await probe(mode, port)).toEqual({
        ok: true,
        protocol: "TLSv1.3",
        group: "X25519MLKEM768",
        groupType: "TLSGroup",
      });
    },
  );

  test.each(protocols)(
    "%s reports the classical group a classical-only server selects",
    async (mode) => {
      const port = await startFixtureServer(mode, CLASSICAL_GROUPS);
      expect(await probe(mode, port)).toMatchObject({
        ok: true,
        protocol: "TLSv1.3",
        group: "X25519",
      });
    },
  );

  test("a closed port is a failed probe, not a crash", async () => {
    const port = await startFixtureServer("tls", PQ_GROUPS);
    servers.pop()?.kill();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await probe("tls", port)).toMatchObject({
      ok: false,
      error: expect.stringContaining("ECONNREFUSED"),
    });
  });

  test("a bad invocation exits non-zero", async () => {
    const { exitCode, stderr } = await captureCommand(
      [resolveNodeBinary(), NODE_PROBE, "ftp", "127.0.0.1", "21"],
      { cwd: scratch },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain("usage:");
  });
});
