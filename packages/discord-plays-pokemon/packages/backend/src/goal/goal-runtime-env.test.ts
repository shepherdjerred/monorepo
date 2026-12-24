import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildEnvironment } from "./goal-runtime-env.ts";

const INPUT = {
  runtimeDirectory: "/app/packages/discord-plays-pokemon",
  helperDirectory: "/tmp/pokemon-goal-bin",
  controlHost: "127.0.0.1",
  controlPort: 4321,
  controlToken: "control-token",
  goalId: "goal-1",
};
const PROXY_URL = "http://arcade@llm-proxy.llm-gateway.svc.cluster.local:8080";
const PROXY_VARIABLES = [
  "HTTPS_PROXY",
  "NO_PROXY",
  "CODEX_CA_CERTIFICATE",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
];

let directory: string;
let caFile: string;
let invalidCaFile: string;

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "goal-runtime-env-"));
  caFile = path.join(directory, "ca.pem");
  invalidCaFile = path.join(directory, "invalid.pem");
  await Bun.write(caFile, "-----BEGIN CERTIFICATE-----\nfixture\n");
  await Bun.write(invalidCaFile, "not a certificate");
});

afterAll(async () => {
  await rm(directory, { recursive: true });
});

describe("buildEnvironment", () => {
  test("forwards only the goal runtime's own variables", async () => {
    const environment = await buildEnvironment(INPUT, {
      PATH: "/usr/local/bin:/usr/bin",
      HOME: "/tmp",
      CODEX_HOME: "/data/goal-auth/codex",
      DISCORD_BOT_TOKEN: "must-not-leak",
      DISCORD_CLIENT_SECRET: "must-not-leak",
      CODEX_AUTH_JSON_B64: "must-not-leak",
      OPENAI_API_KEY: "must-not-leak",
    });

    expect(environment).toMatchObject({
      HOME: "/tmp",
      CODEX_HOME: "/data/goal-auth/codex",
      POKEMONCTL_URL: "http://127.0.0.1:4321",
      POKEMONCTL_TOKEN: "control-token",
      POKEMONCTL_GOAL_ID: "goal-1",
    });
    expect(Object.values(environment)).not.toContain("must-not-leak");
  });

  test("translates the pod's proxy route for the Codex child", async () => {
    const environment = await buildEnvironment(INPUT, {
      AGENT_LLM_PROXY_URL: PROXY_URL,
      AGENT_LLM_PROXY_CA_FILE: caFile,
    });

    expect(environment).toMatchObject({
      HTTPS_PROXY: PROXY_URL,
      NO_PROXY: "localhost,127.0.0.1,::1,.svc,.cluster.local",
      CODEX_CA_CERTIFICATE: caFile,
      NODE_EXTRA_CA_CERTS: caFile,
    });
    expect(environment["SSL_CERT_FILE"]).toBeUndefined();
  });

  test("goes direct without a route, ignoring ambient proxy variables", async () => {
    const environment = await buildEnvironment(
      INPUT,
      Object.fromEntries(PROXY_VARIABLES.map((name) => [name, "ambient"])),
    );

    for (const name of PROXY_VARIABLES) {
      expect(environment[name]).toBeUndefined();
    }
  });

  test("refuses a partial route", async () => {
    await expect(
      buildEnvironment(INPUT, { AGENT_LLM_PROXY_URL: PROXY_URL }),
    ).rejects.toThrow("missing AGENT_LLM_PROXY_CA_FILE");
    await expect(
      buildEnvironment(INPUT, { AGENT_LLM_PROXY_CA_FILE: caFile }),
    ).rejects.toThrow("missing AGENT_LLM_PROXY_URL");
  });

  test("refuses a missing or non-PEM CA file", async () => {
    await expect(
      buildEnvironment(INPUT, {
        AGENT_LLM_PROXY_URL: PROXY_URL,
        AGENT_LLM_PROXY_CA_FILE: path.join(directory, "absent.pem"),
      }),
    ).rejects.toThrow("absent.pem");
    await expect(
      buildEnvironment(INPUT, {
        AGENT_LLM_PROXY_URL: PROXY_URL,
        AGENT_LLM_PROXY_CA_FILE: invalidCaFile,
      }),
    ).rejects.toThrow("does not contain a PEM certificate");
  });
});
