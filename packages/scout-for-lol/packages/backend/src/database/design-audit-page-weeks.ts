import { seedDesignAuditCompare } from "#src/database/design-audit-compare-fixture.ts";
import { seedDesignAuditHome } from "#src/database/design-audit-home-fixture.ts";
import { seedDesignAuditServerWeek } from "#src/database/design-audit-server-fixture.ts";

/**
 * Seed the Server page's week, the Compare page's games against Marrow, and
 * the Home page's streak, pentakill, rank moves, live game and challenge.
 */
export async function seedDesignAuditPageWeeks(
  input: Omit<Parameters<typeof seedDesignAuditCompare>[0], "now"> & {
    discordId: Parameters<typeof seedDesignAuditHome>[0]["discordId"];
  },
) {
  const now = new Date();
  const serverWeek = await seedDesignAuditServerWeek({
    prisma: input.prisma,
    guildId: input.guildId,
    now,
  });
  const { discordId, ...compare } = input;
  const playerCompare = await seedDesignAuditCompare({ ...compare, now });
  const homeFacts = await seedDesignAuditHome({
    prisma: input.prisma,
    guildId: input.guildId,
    discordId,
    now,
  });
  return { serverWeek, playerCompare, homeFacts };
}
