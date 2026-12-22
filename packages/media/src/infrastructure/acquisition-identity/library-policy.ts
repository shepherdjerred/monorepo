import { MediaError } from "#application/errors.ts";
import type { LibrarySeriesManagement } from "#shared/acquisition/library-management.ts";
import type { PlexAccess } from "#shared/plex-events/contract.ts";

export type LibraryManagementInvocation = {
  access: PlexAccess;
};
export type LibraryManagementResult = {
  proof: LibrarySeriesManagement;
} | null;

export function protectLibraryManagement(): never {
  throw new MediaError(
    "library_management_unconfirmed",
    "Existing-library monitoring needs its current owner-approved policy",
    409,
  );
}
