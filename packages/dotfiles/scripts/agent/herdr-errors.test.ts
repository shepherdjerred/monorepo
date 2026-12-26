import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  isScriptSecretKey,
  isScriptUsageError,
  runScriptWithErrorReporting,
  scrubScriptText,
  type ScriptFetch,
} from "../../bin/herdr_worktree/errors-report.ts";
import {
  buildModEnvelope,
  isModSecretKey,
  reportModError,
  scrubModText,
  wrapModAction,
} from "../../private_dot_config/herdr-app/lib/errors.js";

const ScrubCasesSchema = z.object({
  text: z.array(
    z.object({
      name: z.string(),
      input: z.string(),
      output: z.string(),
    }),
  ),
  keys: z.object({
    secret: z.array(z.string()),
    plain: z.array(z.string()),
  }),
});

const scrubCases = ScrubCasesSchema.parse(
  await Bun.file(
    path.resolve(
      import.meta.dirname,
      "../../../bugsink-config/contracts/scrub-cases.json",
    ),
  ).json(),
);

describe("scheduled script error reporting", () => {
  it("matches every text and key case in the shared scrub contract", () => {
    for (const tc of scrubCases.text) {
      expect(scrubScriptText(tc.input), tc.name).toBe(tc.output);
    }
    for (const key of scrubCases.keys.secret) {
      expect(isScriptSecretKey(key), `secret key: ${key}`).toBe(true);
    }
    for (const key of scrubCases.keys.plain) {
      expect(isScriptSecretKey(key), `plain key: ${key}`).toBe(false);
    }
  });

  it("reports scheduled script crashes without args and scrubs credentials", async () => {
    const fakeToken = ["ghp_", "aaaaaaaaaa", "bbbbbbbbbb", "123456"].join("");
    const requests: { url: string; body: string }[] = [];
    const fetchImpl: ScriptFetch = vi.fn(async (url, init) => {
      requests.push({ url, body: init.body });
      return { ok: true };
    });

    await expect(
      runScriptWithErrorReporting(
        {
          service: "herdr-worktree-pool",
          operation: "pool",
          env: { ERRORS_DSN: "https://pub123@errors.sjer.red/42" },
          fetchImpl,
        },
        async () => {
          throw new Error(`git failed with ${fakeToken}`);
        },
      ),
    ).rejects.toThrow("git failed");

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://errors.sjer.red/api/42/envelope/");
    expect(requests[0]?.body).toContain("herdr-worktree-pool");
    expect(requests[0]?.body).toContain("[REDACTED]");
    expect(requests[0]?.body).not.toContain(fakeToken);
  });

  it("skips usage errors in scheduled scripts", async () => {
    const fetchImpl: ScriptFetch = vi.fn(async () => ({ ok: true }));
    expect(
      isScriptUsageError(new Error("Use --seed or --claim <base64url JSON>.")),
    ).toBe(true);

    await expect(
      runScriptWithErrorReporting(
        {
          service: "herdr-worktree-pool",
          operation: "pool",
          env: { ERRORS_DSN: "https://pub123@errors.sjer.red/42" },
          fetchImpl,
        },
        () => {
          throw new Error("Use --seed or --claim <base64url JSON>.");
        },
      ),
    ).rejects.toThrow();

    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("Herdr mod error helper", () => {
  it("matches every text and key case in the shared scrub contract", () => {
    for (const tc of scrubCases.text) {
      expect(scrubModText(tc.input), tc.name).toBe(tc.output);
    }
    for (const key of scrubCases.keys.secret) {
      expect(isModSecretKey(key), `secret key: ${key}`).toBe(true);
    }
    for (const key of scrubCases.keys.plain) {
      expect(isModSecretKey(key), `plain key: ${key}`).toBe(false);
    }
  });

  it("reports Herdr mod errors via envelope, scrubs credentials, and never throws on transport failure", async () => {
    const fakeKey = ["sk-", "aaaaaaaaaa", "bbbbbbbbbb"].join("");
    const envelope = buildModEnvelope(
      "my-agents",
      "refresh",
      new Error(`token ${fakeKey} failed`),
    );
    expect(envelope).toContain('"mod":"my-agents"');
    expect(envelope).toContain('"operation":"refresh"');
    expect(envelope).not.toContain(fakeKey);

    const failingFetch = vi.fn(async () => {
      throw new Error("network down");
    });
    const ok = await reportModError("my-agents", "refresh", new Error("boom"), {
      dsn: "https://pub123@errors.sjer.red/7",
      fetchImpl: failingFetch,
    });
    expect(ok).toBe(false);

    const calls: string[] = [];
    await expect(
      wrapModAction(
        "my-spaces",
        "remove-worktree",
        async () => {
          throw new Error("hc exec crashed");
        },
        {
          shared: () => "https://pub123@errors.sjer.red/7",
          fetchImpl: async (url: string) => {
            calls.push(url);
            return { ok: true };
          },
        },
      ),
    ).rejects.toThrow("hc exec crashed");
    expect(calls).toEqual(["https://errors.sjer.red/api/7/envelope/"]);
  });
});
