import { describe, expect, test } from "vitest";
import { evaluateStage0Safety } from "./stage0-safety.ts";
import { makeContext, makeEmail } from "./test-fixtures.ts";

describe("stage0-safety", () => {
  test("bypasses rescued messages", async () => {
    const result = await evaluateStage0Safety(
      makeEmail(),
      makeContext({ isRescued: () => true }),
    );
    expect(result).toMatchObject({ bypassed: true, reason: "rescued" });
  });

  test("bypasses explicit allowlist rules", async () => {
    const result = await evaluateStage0Safety(
      makeEmail({ fromAddress: "Friend <friend@trusted.example>" }),
      makeContext({
        rules: [
          {
            id: "rule-allow-1",
            kind: "allowlist",
            matchField: "from_domain",
            matchValue: "trusted.example",
            action: "keep",
            enabled: true,
          },
        ],
      }),
    );
    expect(result).toMatchObject({
      bypassed: true,
      reason: "allowlist",
      matchedRuleId: "rule-allow-1",
    });
  });

  test("bypasses known Sent recipients and replied threads", async () => {
    const sentResult = await evaluateStage0Safety(
      makeEmail(),
      makeContext({ isSentRecipient: () => true }),
    );
    expect(sentResult).toMatchObject({
      bypassed: true,
      reason: "sent_or_thread",
    });

    const threadResult = await evaluateStage0Safety(
      makeEmail({ inReplyTo: "<orig@sjer.red>" }),
      makeContext({ isRepliedThread: () => true }),
    );
    expect(threadResult).toMatchObject({
      bypassed: true,
      reason: "sent_or_thread",
    });
  });

  test("bypasses verified known-service domain with aligned DKIM pass", async () => {
    const result = await evaluateStage0Safety(
      makeEmail({
        fromAddress: "GitHub <notifications@github.com>",
        authenticationResults:
          "mx.example; dkim=pass header.d=github.com; spf=pass smtp.mailfrom=github.com; dmarc=pass",
      }),
      makeContext(),
    );
    expect(result).toMatchObject({
      bypassed: true,
      reason: "verified_service_domain",
    });
  });

  test("bypasses verified known-service subdomain with aligned SPF pass", async () => {
    const result = await evaluateStage0Safety(
      makeEmail({
        fromAddress: "alerts@mail.chase.com",
        authenticationResults:
          "mx.example; spf=pass smtp.mailfrom=bounce.chase.com; dkim=none",
      }),
      makeContext(),
    );
    expect(result).toMatchObject({
      bypassed: true,
      reason: "verified_service_domain",
    });
  });

  test("NEVER bypasses spoofed service domain when DKIM/SPF fail or are unaligned", async () => {
    const failedAuth = await evaluateStage0Safety(
      makeEmail({
        fromAddress: "security@chase.com",
        subject: "URGENT: Account suspended - phone number change detected",
        authenticationResults:
          "mx.example; dkim=fail header.d=chase.com; spf=fail smtp.mailfrom=evil.example; dmarc=fail",
      }),
      makeContext(),
    );
    expect(failedAuth).toEqual({ bypassed: false });

    const unalignedDkim = await evaluateStage0Safety(
      makeEmail({
        fromAddress: "security@apple.com",
        subject: "Account suspended - verify immediately",
        authenticationResults:
          "mx.example; dkim=pass header.d=phisher-relay.example; spf=fail",
      }),
      makeContext(),
    );
    expect(unalignedDkim).toEqual({ bypassed: false });
  });

  test("NEVER bypasses unverified lookalike domain even with security-alert subject", async () => {
    const result = await evaluateStage0Safety(
      makeEmail({
        fromAddress: "alerts@chase-security-verify.example",
        subject: "Account suspended — phone number change confirmation",
        authenticationResults:
          "mx.example; dkim=pass header.d=chase-security-verify.example; spf=pass smtp.mailfrom=chase-security-verify.example",
      }),
      makeContext(),
    );
    expect(result).toEqual({ bypassed: false });
  });
});
