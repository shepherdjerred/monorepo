import { describe, expect, it } from "vitest";
import type { MailboxClientPort } from "@shepherdjerred/antispam/mailbox/client.ts";
import { createApp } from "@shepherdjerred/antispam/server.ts";
import { AntispamProcessor } from "@shepherdjerred/antispam/service/processor.ts";
import { InMemoryAntispamRepository } from "@shepherdjerred/antispam/store/memory-repository.ts";
import { extractHeaderForensics } from "./service/header-forensics.ts";
import { AbuseReporter, isVerdictReportable } from "./service/reporter.ts";

const SAMPLE_SES_EML = [
  "Received: from internal.local (10.0.0.5) by mx.example.com; Wed, 1 Jan 2026 00:00:00 +0000",
  "Received: from a8-12.smtp-out.amazonses.com (54.240.8.12) by mx.example.com; Wed, 1 Jan 2026 00:00:00 +0000",
  "X-SES-Outgoing: 2026.01.01-54.240.8.12",
  "From: cold-pitch@spammer.example",
  "Subject: Quick 10-minute chat?",
  "",
  "Would love to show you our AI platform.",
].join("\r\n");

describe("extractHeaderForensics", () => {
  it("extracts earliest public IP and ESP abuse desk from raw RFC 5322 headers", () => {
    const result = extractHeaderForensics(SAMPLE_SES_EML);
    expect(result.originatingIp).toBe("54.240.8.12");
    expect(result.esp).toEqual({
      name: "Amazon SES",
      abuseEmail: "abuse@amazonaws.com",
      matchedBy: "header:x-ses-outgoing",
    });
    expect(result.receivedHopCount).toBe(2);
  });
});

describe("AbuseReporter and corpus labeling", () => {
  it("enforces the reportable verdict allowlist", () => {
    expect(isVerdictReportable("traditional_spam")).toBe(true);
    expect(isVerdictReportable("phishing")).toBe(true);
    expect(isVerdictReportable("llm_cold_outreach")).toBe(true);
    expect(isVerdictReportable("unwanted_marketing")).toBe(false);
    expect(isVerdictReportable("human_recruiting")).toBe(false);
    expect(isVerdictReportable("ham")).toBe(false);
  });

  it("syncs real accounts, labels verdicts, exports JSONL, and previews abuse reports", async () => {
    const repository = new InMemoryAntispamRepository();
    const markedSpam: string[] = [];
    const mailbox: MailboxClientPort = {
      listAccounts: () =>
        Promise.resolve([
          {
            id: "acc-1",
            emailAddress: "user@example.com",
            provider: "fastmail",
          },
        ]),
      listEventsSince: () => Promise.resolve([]),
      getMessage: () => Promise.resolve(null),
      listMessages: () => Promise.resolve([]),
      moveMessage: () => Promise.resolve({ actionId: "act-move" }),
      markAsSpam: (input) => {
        markedSpam.push(input.messageId);
        return Promise.resolve({ actionId: "act-spam" });
      },
      getRawMessage: () =>
        Promise.resolve(new TextEncoder().encode(SAMPLE_SES_EML)),
      streamEvents: () => Promise.resolve(),
    };

    const processor = new AntispamProcessor({
      repository,
      mailbox,
      getFlags: () =>
        Promise.resolve({
          mode: "active",
          tier1Model: "t1",
          tier2Model: "t2",
          confidenceThreshold: 0.85,
        }),
    });

    const synced = await processor.syncAccounts();
    expect(synced).toBe(1);
    const policy = await repository.getAccountPolicy("acc-1");
    expect(policy.emailAddress).toBe("user@example.com");
    expect(policy.provider).toBe("fastmail");
    expect(policy.useNativeSpamFolder).toBe(true);

    const verdict = await repository.saveVerdict({
      accountId: "acc-1",
      mailboxMessageId: "msg-1",
      mailboxEventSeq: 1n,
      stage: "stage2_tier1",
      tierUsed: "tier1",
      verdict: "ham",
      confidence: 0.9,
      category: "ham",
      reason: "Initially looked benign",
      modelId: "t1",
      actionStatus: "kept",
      targetFolder: null,
      mailboxActionId: null,
      aliasClass: "public_contact",
      deliveredTo: "user@example.com",
      fromAddress: "cold-pitch@spammer.example",
      subject: "Quick 10-minute chat?",
      excerptText: "Would love to show you our AI platform.",
      pitchIndicators: [],
      obfuscationFlags: [],
      authSummary: "spf=pass",
    });

    const labeled = await processor.labelVerdict({
      verdictId: verdict.id,
      trueVerdict: "llm_cold_outreach",
      applyAction: "mark_native_spam",
      notes: "Obvious cold pitch",
    });

    expect(labeled.label.wasCorrection).toBe(true);
    expect(markedSpam).toEqual(["msg-1"]);
    expect(labeled.verdict.actionStatus).toBe("moved");

    const stats = await repository.getCorpusStats();
    expect(stats.totalLabeled).toBe(1);
    expect(stats.correctionsCount).toBe(1);

    const app = createApp({ repository, mailbox, processor });
    const exportRes = await app.fetch(
      new Request("http://localhost/api/corpus/export.jsonl"),
    );
    expect(exportRes.status).toBe(200);
    const jsonl = await exportRes.text();
    expect(jsonl).toContain('"trueVerdict":"llm_cold_outreach"');

    const reporter = new AbuseReporter({
      repository,
      mailbox,
      config: {
        spamcopSubmitAddress: "submit.test@spam.spamcop.net",
        abuseIpDbApiKey: "test-key",
        mailApiUrl: "http://mail:7371",
        mailApiToken: "tok",
      },
    });
    const spamVerdict = await repository.saveVerdict({
      ...verdict,
      mailboxMessageId: "msg-2",
      verdict: "llm_cold_outreach",
    });
    const preview = await reporter.preview(spamVerdict);
    expect(preview.reportable).toBe(true);
    expect(preview.hasRawEml).toBe(true);
    expect(preview.forensics?.originatingIp).toBe("54.240.8.12");
    expect(preview.channels.every((c) => c.eligible)).toBe(true);
  });
});
