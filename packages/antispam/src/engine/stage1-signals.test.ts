import { describe, expect, test } from "vitest";
import { parseAuthenticationResults, parseXSpamScore } from "./header-utils.ts";
import {
  classifyAlias,
  computeSprayFingerprint,
  evaluateStage1Signals,
} from "./stage1-signals.ts";
import { makeContext, makeEmail } from "./test-fixtures.ts";

describe("stage1-signals", () => {
  test("parses Authentication-Results SPF/DKIM/DMARC and aligned domains", () => {
    const parsed = parseAuthenticationResults(
      "mx.fastmail.com; dkim=pass header.d=example.org header.s=s1; spf=pass smtp.mailfrom=bounce@mail.example.org; dmarc=pass",
    );
    expect(parsed.spf).toBe("pass");
    expect(parsed.dkim).toBe("pass");
    expect(parsed.dmarc).toBe("pass");
    expect(parsed.dkimDomains).toEqual(["example.org"]);
    expect(parsed.spfDomain).toBe("mail.example.org");
    expect(parsed.summary).toBe("spf=pass dkim=pass dmarc=pass");
  });

  test("classifies aliases into public_contact, auth_only_magnet, service_dedicated, and legacy_account", () => {
    expect(
      classifyAlias("contact@sjer.red", [], "main@sjer.red").aliasClass,
    ).toBe("public_contact");
    expect(classifyAlias("hn@sjer.red", [], "main@sjer.red").aliasClass).toBe(
      "public_contact",
    );
    expect(classifyAlias("auth@sjer.red", [], "main@sjer.red").aliasClass).toBe(
      "auth_only_magnet",
    );
    expect(
      classifyAlias("stripe@sjer.red", [], "main@sjer.red").aliasClass,
    ).toBe("service_dedicated");
    expect(
      classifyAlias("user@gmail.com", [], "user@gmail.com").aliasClass,
    ).toBe("legacy_account");
    expect(
      classifyAlias("student@gatech.edu", [], "student@gatech.edu").aliasClass,
    ).toBe("legacy_account");
  });

  test("normalizes cross-alias spray fingerprints across Re:/Fwd: prefixes", () => {
    const fp1 = computeSprayFingerprint(
      "Quick 15 min chat?",
      "Alex <alex@sub.outreach.io>",
    );
    const fp2 = computeSprayFingerprint(
      "Re: Fwd: Quick 15 min chat?",
      "alex@outreach.io",
    );
    expect(fp1).toBe(fp2);
    expect(fp1).toBe("outreach.io::quick 15 min chat");
  });

  test("flags crossAliasSpray when >= 2 distinct aliases hit in window", async () => {
    const signals = await evaluateStage1Signals(
      makeEmail({ deliveredTo: "hn@sjer.red" }),
      makeContext({
        getSprayHits: () => ["contact@sjer.red"],
      }),
    );

    expect(signals.crossAliasSpray).toBe(true);
    expect(signals.sprayDistinctAliases).toBe(2);
  });

  test("detects returnPathMismatch, replyToMismatch, and parses X-Spam-Score", async () => {
    const signals = await evaluateStage1Signals(
      makeEmail({
        fromAddress: "sales@brand.example",
        returnPath: "<bounce@bulk-mailer.net>",
        replyTo: "personal@other-domain.org",
        xSpamHeadersJson: JSON.stringify({ "X-Spam-Score": "6.4" }),
      }),
      makeContext(),
    );

    expect(signals.returnPathMismatch).toBe(true);
    expect(signals.replyToMismatch).toBe(true);
    expect(signals.xSpamScore).toBe(6.4);
  });

  test("parseXSpamScore handles X-Spam-Status fallback", () => {
    expect(
      parseXSpamScore(
        JSON.stringify({ "X-Spam-Status": "Yes, score=8.2 required=5.0" }),
      ),
    ).toBe(8.2);
    expect(parseXSpamScore("not-json")).toBeNull();
  });

  test("evaluates blocklist and alias_quarantine rules", async () => {
    const signals = await evaluateStage1Signals(
      makeEmail({ fromAddress: "bot@spammer.example" }),
      makeContext({
        rules: [
          {
            id: "rule-block-1",
            kind: "blocklist",
            matchField: "from_domain",
            matchValue: "spammer.example",
            action: "move_spam",
            enabled: true,
          },
        ],
      }),
    );

    expect(signals.matchedRule).toMatchObject({
      ruleId: "rule-block-1",
      kind: "blocklist",
      action: "move_spam",
    });
  });
});
