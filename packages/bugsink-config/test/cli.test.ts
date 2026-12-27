import type { ErrorEvent } from "@sentry/core";
import { describe, expect, it, vi } from "vitest";
import {
  CliUsageError,
  isUsageError,
  prepareCliError,
  reportCliError,
  runCliWithErrorReporting,
  safeCliOperation,
} from "@shepherdjerred/bugsink-config/cli";

describe("CLI and daemon error reporting", () => {
  it("reports crashes and daemon failures with service/component/operation and flushes", async () => {
    const captured: { error: unknown; context: Record<string, unknown> }[] = [];
    const flush = vi.fn(() => Promise.resolve());

    await expect(
      runCliWithErrorReporting(
        {
          service: "toolkit-discord-daemon",
          component: "daemon",
          operation: "serve",
          capture: (error, context) => {
            captured.push({ error, context });
          },
          flush,
        },
        async () => {
          throw new Error("socket bind EACCES");
        },
      ),
    ).rejects.toThrow("socket bind EACCES");

    expect(captured).toHaveLength(1);
    expect(captured[0]?.context).toEqual({
      service: "toolkit-discord-daemon",
      component: "daemon",
      operation: "serve",
    });
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("skips usage errors and does not flush", async () => {
    const capture = vi.fn();
    const flush = vi.fn(() => Promise.resolve());

    const parseArgsError = Object.assign(
      new TypeError("Unknown option '--bogus'"),
      { code: "ERR_PARSE_ARGS_UNKNOWN_OPTION" },
    );

    for (const usageErr of [
      new CliUsageError("bad flag"),
      parseArgsError,
      new Error("Usage: toolkit browser profile create <name>"),
      new Error("Unknown command: nope"),
      new Error('Invalid TTL "99z"'),
    ]) {
      expect(isUsageError(usageErr)).toBe(true);
      await expect(
        runCliWithErrorReporting(
          {
            service: "toolkit",
            component: "cli",
            operation: "browser",
            capture,
            flush,
          },
          () => {
            throw usageErr;
          },
        ),
      ).rejects.toThrow();
    }

    expect(capture).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("never records CLI arguments in operation, context, tags, extra, or contexts", () => {
    const fakeToken = ["ghp_", "1234567890", "abcdef1234"].join("");
    expect(safeCliOperation("pr")).toBe("pr");
    expect(safeCliOperation(`--token=${fakeToken}`)).toBe("cli");
    expect(safeCliOperation("/Users/jerred/secret")).toBe("cli");
    expect(safeCliOperation(undefined, "daemon")).toBe("daemon");

    const captured: Record<string, unknown>[] = [];
    reportCliError(
      new Error("boom"),
      {
        service: "toolkit",
        operation: "pr",
        argv: "secret-arg",
        args: "--password=123",
        commandLine: "toolkit pr --token=abc",
      },
      {
        capture: (_err, ctx) => {
          captured.push(ctx);
        },
      },
    );
    expect(captured[0]).toEqual({ service: "toolkit", operation: "pr" });

    const fakeJwt = [
      "eyJ",
      "aaaaaaaaaa",
      ".",
      "bbbbbbbbbb",
      ".",
      "cccccccccc",
    ].join("");
    const event: ErrorEvent = {
      type: undefined,
      message: `failed with Bearer ${fakeJwt}`,
      tags: { argv: "secret", custom: "ok" },
      extra: { args: ["--secret"], command_line: "toolkit secret", safe: 42 },
      contexts: {
        runtime: { name: "bun", argv: ["toolkit", "secret"] },
        argv: { raw: "secret" },
      },
    };
    const prepared = prepareCliError(event, undefined, {
      service: "toolkit",
      component: "cli",
      operation: "pr",
    });

    expect(prepared.tags).toEqual({
      service: "toolkit",
      component: "cli",
      operation: "pr",
      custom: "ok",
    });
    expect(prepared.extra).toEqual({ safe: 42 });
    expect(prepared.contexts).toEqual({ runtime: { name: "bun" } });
    expect(prepared.message).not.toContain(fakeJwt);
  });
});
