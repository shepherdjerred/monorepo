import type { VisibilitySections } from "#infrastructure/visibility/access.ts";

export type LibraryReadSettings = {
  serverMachineId?: string | undefined;
  sections?: Partial<VisibilitySections> | undefined;
};

/**
 * A movie's availability as a library view shows it. A series has no single state.
 */
export function libraryAvailability<Availability extends string>(
  media: { id: string; kind: string; availability: Availability },
  external: ReadonlySet<string>,
): Availability | "available" | null {
  if (media.kind === "series") return null;
  return external.has(media.id) ? "available" : media.availability;
}
