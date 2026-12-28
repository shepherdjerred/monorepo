import type { ErrorEvent } from "@sentry/core";
import { describe, expect, test } from "vitest";
import {
  isSecretKey,
  scrubErrorEvent,
  scrubText,
} from "@shepherdjerred/bugsink-config/scrub";
import cases from "@shepherdjerred/bugsink-config/scrub-cases.json";

describe("shared scrub cases", () => {
  test.each(cases.text)("$name", ({ input, output }) => {
    expect(scrubText(input)).toBe(output);
    expect(scrubText(output)).toBe(output);
  });
  test.each(cases.keys.secret)("%s is a secret key", (key) => {
    expect(isSecretKey(key)).toBe(true);
  });
  test.each(cases.keys.plain)("%s is an ordinary key", (key) => {
    expect(isSecretKey(key)).toBe(false);
  });
});

test("an event keeps its context and loses only credentials", () => {
  const event: ErrorEvent = {
    type: undefined,
    message: "failed with password=hunter2",
    tags: { route: "/x", api_key: "abc", attempt: 3 },
    extra: { nested: { token: "abc", player: "Steve" } },
    contexts: { job: { id: "j-1", cookie: "abc" } },
    user: { id: "42", ip_address: "192.0.2.1", email: "a@example.test" },
    request: {
      url: "https://x.test/a?token=abc",
      method: "POST",
      data: "body",
      headers: { "x-any": "1" },
    },
    breadcrumbs: [{ message: "Bearer abc", data: { url: "/a", token: "abc" } }],
    exception: {
      values: [
        {
          type: "Error",
          value: "row 7 failed",
          stacktrace: {
            frames: [
              { filename: "/app/src/a.ts", vars: { secret: "abc" } },
              { filename: "→ 12 await db.user.findMany(" },
            ],
          },
        },
      ],
    },
  };
  expect(scrubErrorEvent(event)).toEqual({
    type: undefined,
    message: "failed with password=[REDACTED]",
    tags: { route: "/x", api_key: "[REDACTED]", attempt: 3 },
    extra: { nested: { token: "[REDACTED]", player: "Steve" } },
    contexts: { job: { id: "j-1", cookie: "[REDACTED]" } },
    user: { id: "42" },
    request: { url: "https://x.test/a?token=[REDACTED]", method: "POST" },
    breadcrumbs: [
      {
        message: "Bearer [REDACTED]",
        data: { url: "/a", token: "[REDACTED]" },
      },
    ],
    exception: {
      values: [
        {
          type: "Error",
          value: "row 7 failed",
          stacktrace: { frames: [{ filename: "/app/src/a.ts" }] },
        },
      ],
    },
  });
});

test("normalizes in_app for repo-relative AOT frames and node_modules", () => {
  const event: ErrorEvent = {
    type: undefined,
    exception: {
      values: [
        {
          type: "Error",
          value: "aot boom",
          stacktrace: {
            frames: [
              {
                filename: "packages/storm-account/src/server/index.ts",
                in_app: false,
              },
              {
                filename: "node_modules/hono/dist/index.js",
                in_app: true,
              },
            ],
          },
        },
      ],
    },
  };
  expect(
    scrubErrorEvent(event).exception?.values?.[0]?.stacktrace?.frames,
  ).toEqual([
    {
      filename: "packages/storm-account/src/server/index.ts",
      in_app: true,
    },
    {
      filename: "node_modules/hono/dist/index.js",
      in_app: false,
    },
  ]);
});
