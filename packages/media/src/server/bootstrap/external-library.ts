import { mediaBehaviorConfig } from "#infrastructure/config.ts";
import type { Database } from "#infrastructure/database.ts";
import { createExternalEditionCorrection } from "#infrastructure/external-library/edition/correction.ts";
import { PrismaExternalEditionStore } from "#infrastructure/external-library/edition/records.ts";
import { PrismaExternalLibraryRegistration } from "#infrastructure/external-library/registration/service.ts";
import type { PrismaPlexAdministration } from "#infrastructure/plex-admin.ts";
import type { ExternalLibraryAdministration } from "#server/external-library-routes.ts";

export function createExternalLibraryAdministration(
  database: Database,
  bootstrap: { ENVIRONMENT: string; PLEX_SERVER_MACHINE_ID: string },
  plexAdministration: Pick<PrismaPlexAdministration, "libraryClient">,
): ExternalLibraryAdministration {
  const config = () => mediaBehaviorConfig(bootstrap.ENVIRONMENT, true);
  return {
    registration: new PrismaExternalLibraryRegistration(database, {
      serverMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
      ownerClient: (actor) => plexAdministration.libraryClient(actor),
      sections: async () => {
        const current = config();
        const [movie, series] = await Promise.all([
          current.get("permittedMovieSectionId"),
          current.get("permittedTvSectionId"),
        ]);
        return { movie: movie.value, series: series.value };
      },
    }),
    edition: async (actor) =>
      createExternalEditionCorrection({
        plex: await plexAdministration.libraryClient(actor),
        store: new PrismaExternalEditionStore(database),
        expectedServerMachineId: bootstrap.PLEX_SERVER_MACHINE_ID,
        permittedMovieSection: async () => {
          const section = await config().get("permittedMovieSectionId");
          return section.value;
        },
      }),
  };
}
