import { seedDesignAuditCompare } from "#src/database/design-audit-compare-fixture.ts";
import { seedDesignAuditServerWeek } from "#src/database/design-audit-server-fixture.ts";

/** Seed the Server page's week and the Compare page's games against Marrow. */
export async function seedDesignAuditPageWeeks(
  input: Omit<Parameters<typeof seedDesignAuditCompare>[0], "now">,
) {
  const now = new Date();
  const serverWeek = await seedDesignAuditServerWeek({
    prisma: input.prisma,
    guildId: input.guildId,
    now,
  });
  const playerCompare = await seedDesignAuditCompare({ ...input, now });
  return { serverWeek, playerCompare };
}
