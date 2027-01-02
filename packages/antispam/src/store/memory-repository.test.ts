import { describe, expect, test } from "vitest";
import { InMemoryAntispamRepository } from "./memory-repository.ts";

describe("InMemoryAntispamRepository", () => {
  test("seeds default shadow policy for unknown accounts and updates policies", async () => {
    const repo = new InMemoryAntispamRepository();
    const policy = await repo.getAccountPolicy("acct-fastmail");

    expect(policy.mode).toBe("shadow");
    expect(policy.targetFolder).toBe("Suspected Spam");
    expect(policy.recruitingPolicy).toBe("keep_inbox");
    expect(policy.referralPolicy).toBe("keep_inbox");
    expect(policy.filterMarketing).toBe(false);

    const updated = await repo.upsertAccountPolicy({
      accountId: "acct-fastmail",
      emailAddress: "jerred@sjer.red",
      provider: "fastmail",
      mode: "active",
      filterMarketing: true,
    });
    expect(updated.mode).toBe("active");
    expect(updated.emailAddress).toBe("jerred@sjer.red");
    expect(updated.filterMarketing).toBe(true);

    const list = await repo.listAccountPolicies();
    expect(list).toHaveLength(1);
  });

  test("saves, queries, updates verdicts, and prunes old excerpts", async () => {
    let currentTime = new Date("2026-01-01T00:00:00.000Z");
    const repo = new InMemoryAntispamRepository({ now: () => currentTime });

    const oldVerdict = await repo.saveVerdict({
      accountId: "acct-1",
      mailboxMessageId: "msg-old",
      mailboxEventSeq: 1n,
      stage: "stage2_tier2",
      tierUsed: "tier2",
      verdict: "llm_cold_outreach",
      confidence: 0.96,
      category: "cold_sales",
      reason: "Unsolicited SaaS pitch",
      modelId: "gpt-6.1-terra",
      actionStatus: "shadow_would_move",
      targetFolder: "Suspected Spam",
      mailboxActionId: null,
      aliasClass: "public_contact",
      deliveredTo: "contact@sjer.red",
      fromAddress: "sales@pitch.io",
      subject: "Quick 15-min chat?",
      excerptText: "Old sensitive excerpt",
      pitchIndicators: ["15-min chat"],
      obfuscationFlags: [],
      authSummary: "spf=pass dkim=pass dmarc=pass",
    });

    currentTime = new Date("2026-03-01T00:00:00.000Z");
    const newVerdict = await repo.saveVerdict({
      accountId: "acct-1",
      mailboxMessageId: "msg-new",
      mailboxEventSeq: 2n,
      stage: "stage0_bypass",
      tierUsed: "none",
      verdict: "ham",
      confidence: 1,
      category: "allowlist",
      reason: "Allowlisted sender",
      modelId: null,
      actionStatus: "kept",
      targetFolder: null,
      mailboxActionId: null,
      aliasClass: "service_dedicated",
      deliveredTo: "github@sjer.red",
      fromAddress: "friend@example.com",
      subject: "Lunch?",
      excerptText: "Recent excerpt",
      pitchIndicators: [],
      obfuscationFlags: [],
      authSummary: "spf=pass",
    });

    expect(await repo.getVerdictByMessageId("msg-old")).toMatchObject({
      id: oldVerdict.id,
    });
    expect(
      await repo.listVerdicts({ verdict: "llm_cold_outreach" }),
    ).toHaveLength(1);

    const patched = await repo.updateVerdictAction(oldVerdict.id, {
      actionStatus: "moved",
      mailboxActionId: "act-1",
    });
    expect(patched?.actionStatus).toBe("moved");
    expect(patched?.mailboxActionId).toBe("act-1");

    const pruned = await repo.pruneOldExcerpts(
      new Date("2026-02-01T00:00:00.000Z"),
    );
    expect(pruned).toBe(1);
    const oldAfterPrune = await repo.getVerdict(oldVerdict.id);
    const newAfterPrune = await repo.getVerdict(newVerdict.id);
    expect(oldAfterPrune?.excerptText).toBeNull();
    expect(newAfterPrune?.excerptText).toBe("Recent excerpt");
  });

  test("tracks rules, rescues, feedback, alias stats, spray hits, cursor, and overview", async () => {
    let currentTime = new Date("2026-02-10T12:00:00.000Z");
    const repo = new InMemoryAntispamRepository({ now: () => currentTime });

    const rule = await repo.upsertRule({
      kind: "allowlist",
      matchField: "from_domain",
      matchValue: "trusted.org",
      action: "keep",
    });
    expect(await repo.listRules()).toHaveLength(1);
    expect(await repo.deleteRule(rule.id)).toBe(true);
    expect(await repo.listRules()).toHaveLength(0);

    expect(await repo.isRescued("msg-1")).toBe(false);
    const initialRescuedAt = new Date("2026-02-10T12:00:00.000Z");
    const firstRescue = await repo.markRescued({
      mailboxMessageId: "msg-1",
      accountId: "acct-1",
      fromAddress: "a@b.com",
      reason: "Rescued by operator",
    });
    expect(firstRescue.rescuedAt).toEqual(initialRescuedAt);
    expect(await repo.isRescued("msg-1")).toBe(true);

    currentTime = new Date("2026-02-10T12:30:00.000Z");
    const secondRescue = await repo.markRescued({
      mailboxMessageId: "msg-1",
      accountId: "acct-1",
      fromAddress: "a@b.com",
      reason: "Updated rescue reason",
      rescuedAt: new Date("2026-02-10T12:30:00.000Z"),
    });
    expect(secondRescue.reason).toBe("Updated rescue reason");
    expect(secondRescue.rescuedAt).toEqual(initialRescuedAt);
    currentTime = initialRescuedAt;

    await repo.recordFeedback({
      mailboxMessageId: "msg-1",
      accountId: "acct-1",
      kind: "false_positive",
      source: "operator_undo",
      fromAddress: "a@b.com",
      subject: "Hi",
    });
    expect(await repo.listRecentFeedback(5, "acct-1")).toHaveLength(1);

    await repo.incrementAliasStats("acct-1", "Contact@sjer.red", true, false);
    await repo.incrementAliasStats("acct-1", "contact@sjer.red", false, true);
    const aliases = await repo.listAliasStats();
    expect(aliases[0]).toMatchObject({
      deliveredTo: "contact@sjer.red",
      totalCount: 2,
      spamCount: 1,
      rescuedCount: 1,
    });

    await repo.recordSprayHit({
      fingerprint: "fp-1",
      accountId: "acct-1",
      deliveredTo: "contact@sjer.red",
      fromAddress: "spam@bot.io",
      subject: "Pitch",
    });
    currentTime = new Date("2026-02-10T13:00:00.000Z");
    await repo.recordSprayHit({
      fingerprint: "fp-1",
      accountId: "acct-1",
      deliveredTo: "hn@sjer.red",
      fromAddress: "spam@bot.io",
      subject: "Pitch",
    });
    expect(
      await repo.countDistinctSprayAliases(
        "fp-1",
        new Date("2026-02-10T11:00:00.000Z"),
      ),
    ).toBe(2);

    await repo.setCursor("antispam", 123n);
    expect(await repo.getCursor()).toBe(123n);

    const overview = await repo.getOverviewStats();
    expect(overview.cursorEventSeq).toBe(123n);
    expect(overview.rescuedCount).toBe(1);
  });
});
