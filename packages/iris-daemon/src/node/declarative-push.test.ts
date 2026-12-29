import crypto from "node:crypto";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { PlanStatus } from "@shepherdjerred/iris-protocol/interactive";
import { describe, expect, test } from "vitest";
import {
  DEFAULT_PUBLIC_ORIGIN,
  serializeDeclarativeWebPushPayload,
} from "#src/node/declarative-push.ts";
import {
  buildPushPayloadForEvent,
  encryptWebPushPayload,
} from "#src/node/web-push.ts";

const NO_SESSION = () => null;

function mkPlanEvent(status: PlanStatus, stepCount = 3): StreamEvent {
  const now = new Date().toISOString();
  return {
    seq: 10,
    eventId: "e-plan",
    sessionId: "topic-plan",
    timestamp: now,
    type: "plan_updated",
    plan: {
      id: "plan-1",
      title: "Migrate push format",
      status,
      steps: Array.from({ length: stepCount }, (_, idx) => ({
        id: `s-${String(idx + 1)}`,
        title: `Step ${String(idx + 1)}`,
        status: "pending" as const,
      })),
      updatedAt: now,
    },
  };
}

function mkQuestionEvent(overrides?: {
  readonly title?: string;
  readonly questionText?: string;
}): StreamEvent {
  const now = new Date().toISOString();
  return {
    seq: 11,
    eventId: "e-q",
    sessionId: "topic-q",
    timestamp: now,
    type: "question_requested",
    question: {
      id: "q-42",
      sessionId: "topic-q",
      toolCallId: "tc-1",
      ...(overrides?.title === undefined ? {} : { title: overrides.title }),
      questions: [
        {
          id: "item-1",
          question:
            overrides?.questionText ?? "Which **region** should I deploy to?",
          multiSelect: false,
          options: [
            { id: "us", label: "US", recommended: true },
            { id: "eu", label: "EU", recommended: false },
          ],
          allowOther: true,
        },
      ],
      createdAt: now,
    },
  };
}

describe("serializeDeclarativeWebPushPayload", () => {
  test("emits Safari 18.4+ Declarative Web Push envelope and legacy SW top-level fields", () => {
    const raw = serializeDeclarativeWebPushPayload(
      {
        title: "Iris needs approval",
        body: "Send email to team",
        url: "/c/topic-42",
        tag: "approval:apr-1",
        badge: 3,
      },
      "https://jobs.tailnet-1a49.ts.net:8443/ignored/path",
    );
    expect(JSON.parse(raw)).toEqual({
      web_push: 8030,
      notification: {
        title: "Iris needs approval",
        body: "Send email to team",
        navigate: "https://jobs.tailnet-1a49.ts.net:8443/c/topic-42",
        icon: "https://jobs.tailnet-1a49.ts.net:8443/icon-192.png",
        tag: "approval:apr-1",
        app_badge: 3,
        mutable: false,
      },
      title: "Iris needs approval",
      body: "Send email to team",
      url: "/c/topic-42",
      tag: "approval:apr-1",
      badge: 3,
    });
  });

  test("omits optional tag/app_badge/badge and normalizes invalid or cross-origin URLs", () => {
    for (const badOrigin of ["", "   ", "not-a-url", "http://localhost:8443"]) {
      const parsed = JSON.parse(
        serializeDeclarativeWebPushPayload(
          { title: "Hello", body: "World" },
          badOrigin,
        ),
      );
      expect(parsed).toEqual({
        web_push: 8030,
        notification: {
          title: "Hello",
          body: "World",
          navigate: `${DEFAULT_PUBLIC_ORIGIN}/`,
          icon: `${DEFAULT_PUBLIC_ORIGIN}/icon-192.png`,
          mutable: false,
        },
        title: "Hello",
        body: "World",
        url: "/",
      });
      expect("tag" in parsed).toBe(false);
      expect("badge" in parsed).toBe(false);
      expect("tag" in parsed.notification).toBe(false);
      expect("app_badge" in parsed.notification).toBe(false);
    }

    const crossOrigin = JSON.parse(
      serializeDeclarativeWebPushPayload(
        { title: "Safe", body: "Link", url: "https://evil.example/phish" },
        DEFAULT_PUBLIC_ORIGIN,
      ),
    );
    expect(crossOrigin.notification.navigate).toBe(`${DEFAULT_PUBLIC_ORIGIN}/`);
  });

  test("bounds oversized multi-byte title and body within single aes128gcm record limit", () => {
    const raw = serializeDeclarativeWebPushPayload(
      {
        title: "🔥".repeat(400),
        body: "\u0000".repeat(1000) + "🚀".repeat(1000),
        url: "/c/topic-big",
        tag: "t".repeat(300),
        badge: 9,
      },
      DEFAULT_PUBLIC_ORIGIN,
    );
    expect(Buffer.byteLength(raw, "utf8")).toBeLessThan(4080);

    const parsed = JSON.parse(raw);
    expect(parsed.web_push).toBe(8030);
    expect(parsed.notification.mutable).toBe(false);
    expect(parsed.notification.title).toBe(parsed.title);
    expect(parsed.notification.body).toBe(parsed.body);

    const ecdh = crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    const encrypted = encryptWebPushPayload(
      raw,
      ecdh.getPublicKey().toString("base64url"),
      crypto.randomBytes(16).toString("base64url"),
    );
    expect(encrypted.length).toBeGreaterThan(86);
  });
});

describe("interactive push event triggers", () => {
  test("maps question_requested with and without explicit title", () => {
    expect(
      buildPushPayloadForEvent(
        mkQuestionEvent({ title: "Deploy target" }),
        NO_SESSION,
      ),
    ).toEqual({
      title: "Deploy target",
      body: "Which region should I deploy to?",
      url: "/c/topic-q",
      tag: "question:q-42",
      urgency: "high",
    });

    expect(buildPushPayloadForEvent(mkQuestionEvent(), NO_SESSION)).toEqual({
      title: "Iris has a question",
      body: "Which region should I deploy to?",
      url: "/c/topic-q",
      tag: "question:q-42",
      urgency: "high",
    });
  });

  test("maps plan_updated only when awaiting_approval and ignores other statuses", () => {
    expect(
      buildPushPayloadForEvent(mkPlanEvent("awaiting_approval", 3), NO_SESSION),
    ).toEqual({
      title: "Review plan: Migrate push format",
      body: "3 steps awaiting approval",
      url: "/c/topic-plan",
      tag: "plan:plan-1",
      urgency: "high",
    });

    expect(
      buildPushPayloadForEvent(mkPlanEvent("awaiting_approval", 1), NO_SESSION),
    ).toEqual({
      title: "Review plan: Migrate push format",
      body: "1 step awaiting approval",
      url: "/c/topic-plan",
      tag: "plan:plan-1",
      urgency: "high",
    });

    for (const status of [
      "active",
      "approved",
      "completed",
      "cancelled",
    ] as const) {
      expect(
        buildPushPayloadForEvent(mkPlanEvent(status), NO_SESSION),
      ).toBeNull();
    }
  });
});
