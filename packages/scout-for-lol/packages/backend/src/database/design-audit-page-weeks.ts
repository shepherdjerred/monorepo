import { seedDesignAuditCompare } from "#src/database/design-audit-compare-fixture.ts";
import { seedDesignAuditHome } from "#src/database/design-audit-home-fixture.ts";
import { seedDesignAuditServerWeek } from "#src/database/design-audit-server-fixture.ts";

/**
 * Seed the Server page's week, the Compare page's games against Marrow, and
 * the Home page's streak, pentakill, rank moves, live game and challenge.
 */
export async function seedDesignAuditPageWeeks(
  input: Parameters<typeof seedDesignAuditCompare>[0] & {
    accountId: Parameters<typeof seedDesignAuditHome>[0]["accountId"];
    discordId: Parameters<typeof seedDesignAuditHome>[0]["discordId"];
  },
) {
  const { now } = input;
  const serverWeek = await seedDesignAuditServerWeek({
    prisma: input.prisma,
    guildId: input.guildId,
    now,
  });
  const { accountId, discordId, ...compare } = input;
  const playerCompare = await seedDesignAuditCompare(compare);
  const homeFacts = await seedDesignAuditHome({
    prisma: input.prisma,
    guildId: input.guildId,
    accountId,
    discordId,
    now,
  });
  return { serverWeek, playerCompare, homeFacts };
}
