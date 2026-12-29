import { proxyActivities } from "@temporalio/workflow";
import type { DnsAuditActivities } from "#activities/homelab/dns-audit.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { DnsCheckResult } from "#shared/types.ts";

const { getDomains, checkDomain, logAuditResults } =
  proxyActivities<DnsAuditActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "1 minute",
    retry: {
      maximumAttempts: 3,
      initialInterval: "10 seconds",
      maximumInterval: "1 minute",
    },
  });

export async function runDnsAudit(): Promise<void> {
  const { emailDomains, noEmailDomains } = await getDomains();

  const results: DnsCheckResult[] = [];

  // Check email domains
  for (const domain of emailDomains) {
    const result = await checkDomain(domain, false);
    results.push(result);
  }

  // Check parked (no-email) domains
  for (const domain of noEmailDomains) {
    const result = await checkDomain(domain, true);
    results.push(result);
  }

  await logAuditResults(results);
}
