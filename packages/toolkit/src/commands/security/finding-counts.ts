import type {
  FindingSeverity,
  ListFindingsInput,
} from "@shepherdjerred/security/contract";

export async function countOpenFindings(
  list: (
    input: ListFindingsInput,
  ) => Promise<readonly { severity: FindingSeverity }[]>,
  projectSlug: string,
) {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0, total: 0 };
  const limit = 500;
  for (;;) {
    const page = await list({
      projectSlug,
      statuses: ["open", "in_progress"],
      limit,
      ...(counts.total === 0 ? {} : { offset: counts.total }),
    });
    for (const row of page) counts[row.severity]++;
    counts.total += page.length;
    if (page.length < limit) return counts;
  }
}
