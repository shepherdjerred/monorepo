import type { Prisma } from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import type { LibrarySeriesManagement } from "#shared/acquisition/library-management.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import type {
  PlexAccess,
  PlexBindingFreshness,
} from "#shared/plex-binding/contract.ts";

export type LibraryManagementInvocation = {
  freshness: PlexBindingFreshness;
  budget: PublicationAuthorityReadBudget;
  access: PlexAccess;
};
export type LibraryManagementResult = {
  proof: LibrarySeriesManagement;
  freshness: PlexBindingFreshness;
} | null;

export function protectLibraryManagement(): never {
  throw new MediaError(
    "library_management_unconfirmed",
    "Existing-library monitoring needs its current owner-approved policy",
    409,
  );
}

export async function readLibraryOwnerActor(
  tx: Prisma.TransactionClient,
  actorId: string,
  budget: PublicationAuthorityReadBudget,
) {
  await tx.$queryRaw`SELECT id FROM "MediaUser" WHERE id=${actorId} FOR SHARE`;
  const actor = await tx.mediaUser.findUniqueOrThrow({
    where: { id: actorId },
  });
  budget.consume(1);
  if (actor.role !== "owner" || actor.restricted) protectLibraryManagement();
  return actor;
}
