import { createHmac } from "node:crypto";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { runPhpScript } from "#scripts/php-toolchain.ts";

const packages = path.resolve(import.meta.dirname, "../..");
const key = "made-up-pass-key-for-tests-only-0000";
const HOUR = 3600;
const seconds = () => Math.floor(Date.now() / 1000);

/** The cases both sides must agree on belong to the account site, which owns the endpoint. */
const VectorsSchema = z.object({
  key: z.string(),
  forumOrigin: z.string(),
  accountOrigin: z.string(),
  cases: z.array(
    z.object({
      name: z.string(),
      answer: z.number(),
      report: z.string(),
      claims: z.record(z.string(), z.unknown()),
    }),
  ),
});
const SentClaimsSchema = z.object({
  nonce: z.string().regex(/^[0-9a-f]{32}$/u),
  iat: z.number(),
  exp: z.number(),
  purpose: z.literal("storm-account-forum-ended"),
  sub: z.number(),
  reason: z.string(),
  through: z.number(),
});
const ResultSchema = z.object({
  output: z.array(z.union([z.string(), z.number(), z.null()])),
  queued: z.array(z.record(z.string(), z.unknown())),
  errors: z.string(),
});

async function run(steps: unknown[], env: Record<string, string>) {
  const { exitCode, stdout } = await runPhpScript(["test/sessions-ended.php"], {
    STORM_FORUM_ACCOUNT_CLIENT_SECRET: "made-up-client-secret-for-tests-00",
    STORM_FORUM_ACCOUNT_PASS_KEY: key,
    FORUM_URL: "http://127.0.0.1:1",
    ...env,
    FIXTURE_INPUT: JSON.stringify(steps),
  });
  expect(exitCode, stdout).toBe(0);
  return ResultSchema.parse(JSON.parse(stdout));
}

it("signs exactly the messages the account site accepts", async () => {
  const file = path.join(
    packages,
    "storm-account/src/server/trips/forum-ended.vectors.json",
  );
  const vectors = VectorsSchema.parse(await Bun.file(file).json());
  const accepted = vectors.cases.filter(({ answer }) => answer === 204);
  expect(accepted.length).toBeGreaterThan(0);
  const { output } = await run(
    accepted.map(({ claims }) => ({
      user: claims["sub"],
      reason: claims["reason"],
      through: claims["through"],
      now: claims["iat"],
      nonce: claims["nonce"],
    })),
    {
      STORM_FORUM_ACCOUNT_ORIGIN: vectors.accountOrigin,
      STORM_FORUM_ACCOUNT_PASS_KEY: vectors.key,
      FORUM_URL: vectors.forumOrigin,
    },
  );
  expect(output).toEqual(accepted.map(({ report }) => report));
});

it("queues nothing while sign-in is off, and no secret while it is on", async () => {
  const step = { user: 4242, reason: "banned", through: 0 };
  const off = await run([step], { STORM_FORUM_ACCOUNT_ORIGIN: "" });
  expect(off.queued).toEqual([]);
  const on = await run([step, step], {
    STORM_FORUM_ACCOUNT_ORIGIN: "https://account.example",
  });
  expect(on.queued).toHaveLength(2);
  expect(on.queued[0]).toEqual({
    key: expect.stringMatching(/^stormSessionsEnded[0-9a-f]{16}$/u),
    class: String.raw`Storm\Forum:SessionsEnded`,
    manual: false,
    user: 4242,
    reason: "banned",
    through: expect.any(Number),
    tries: 0,
  });
  expect(on.queued[0]?.["key"]).not.toBe(on.queued[1]?.["key"]);
});

describe("sending", () => {
  let status = 204;
  let hangs = false;
  let received: { path: string; report: string }[] = [];
  let server: ReturnType<typeof Bun.serve>;
  let env: Record<string, string> = {};

  beforeEach(() => {
    received = [];
    hangs = false;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const form = new URLSearchParams(await request.text());
        expect([...form.keys()]).toEqual(["report"]);
        received.push({
          path: `${request.method} ${new URL(request.url).pathname}`,
          report: form.get("report") ?? "",
        });
        if (hangs) return Promise.race<Response>([]);
        return new Response(null, { status });
      },
    });
    env = {
      STORM_FORUM_ACCOUNT_ORIGIN: `http://127.0.0.1:${String(server.port)}`,
    };
  });
  afterEach(async () => {
    await server.stop(true);
  });

  const claimsSent = () =>
    received.map(({ path: target, report }) => {
      expect(target).toBe("POST /login/forum/ended");
      const [payload = "", signature] = report.split(".");
      expect(signature).toBe(
        createHmac("sha256", key).update(payload).digest("base64url"),
      );
      return SentClaimsSchema.parse(
        JSON.parse(Buffer.from(payload, "base64url").toString()),
      );
    });

  it("is finished at a 204 and tries again after anything else", async () => {
    const message = { user: 4242, reason: "banned", through: seconds() - 30 };
    status = 204;
    const done = await run([{ ...message, tries: 0 }], env);
    expect(done).toEqual({ output: [null], queued: [], errors: "" });
    for (status of [200, 302, 400, 404, 429, 503]) {
      const again = await run([{ ...message, tries: 0 }], env);
      expect(again, String(status)).toEqual({
        output: [60],
        queued: [],
        errors: "",
      });
    }
    const claims = claimsSent();
    expect(claims).toHaveLength(7);
    expect(new Set(claims.map(({ nonce }) => nonce)).size).toBe(7);
    for (const { sub, reason, through, iat, exp } of claims) {
      expect({ user: sub, reason, through }).toEqual(message);
      expect(exp - iat).toBe(60);
      expect(iat).toBeGreaterThanOrEqual(through);
    }
  });

  it("waits longer each time, then gives up, and names nobody in the log", async () => {
    status = 404;
    const message = { user: 987_654, reason: "banned", through: seconds() };
    const waiting = await run(
      [0, 1, 2, 3, 5, 70].map((tries) => ({ ...message, tries })),
      env,
    );
    expect(waiting.output).toEqual([60, 120, 240, 480, 600, 600]);
    expect(waiting.errors).toBe("");

    const slow = await run([{ ...message, tries: 4 }], env);
    expect(slow.output).toEqual([600]);
    expect(slow.errors).toContain("has not been told yet");

    const late = { ...message, through: seconds() - 13 * HOUR, tries: 80 };
    const over = await run([late], env);
    expect(over.output).toEqual([null]);
    expect(over.errors).toContain("was never told");
    for (const errors of [slow.errors, over.errors]) {
      expect(errors).toContain("HTTP 404");
      for (const secret of [
        "987654",
        key,
        ...received.map(({ report }) => report),
      ]) {
        expect(errors).not.toContain(secret);
      }
    }
  });

  it("stops after one slow answer, even when that one worked", async () => {
    status = 204;
    const message = { user: 4242, reason: "deleted", through: seconds() };
    const { output } = await run(
      [0, 0, 0].map((tries) => ({ ...message, tries })),
      { ...env, FIXTURE_SLOW: "1" },
    );
    expect(output).toEqual([null, 60, 60]);
    expect(received).toHaveLength(1);
  });

  it("records a missing setting as that, not as no answer", async () => {
    const message = { user: 4242, reason: "banned", through: seconds() };
    const { output, errors } = await run([{ ...message, tries: 4 }], {
      STORM_FORUM_ACCOUNT_ORIGIN: env["STORM_FORUM_ACCOUNT_ORIGIN"] ?? "",
      STORM_FORUM_ACCOUNT_PASS_KEY: "too-short",
    });
    expect(output).toEqual([600]);
    expect(errors).toContain("not configured");
    expect(errors).not.toContain("no answer");
    expect(received).toEqual([]);
  });

  it("waits for one timeout when nobody answers, not one for each message", async () => {
    hangs = true;
    const message = { user: 4242, reason: "deleted", through: seconds() };
    const started = await run(
      [0, 0, 0].map((tries) => ({ ...message, tries })),
      env,
    );
    expect(started.output).toEqual([60, 60, 60]);
    expect(started.errors).toBe("");
    expect(received).toHaveLength(1);
  }, 20_000);
});
