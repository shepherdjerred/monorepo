import type { MediaAutomationContext } from "#automation/context.ts";
import type { LegacyTitle } from "#domain/legacy-handover/step.ts";
import type { MaintainerrClient } from "#integrations/legacy-apps/maintainerr.ts";

/** What the handover needs from Sonarr or Radarr. */
export type LegacyApp = {
  name: "sonarr" | "radarr";
  titles: () => Promise<LegacyTitle[]>;
  files: (id: number) => Promise<string[]>;
  release: (id: number) => Promise<void>;
};

export type LegacyHandoverContext = Pick<
  MediaAutomationContext,
  | "db"
  | "serverMachineId"
  | "permittedSections"
  | "plexBindingExecution"
  | "refreshRequesterAccess"
> & {
  plex: Pick<MediaAutomationContext["plex"], "metadata">;
  apps: readonly LegacyApp[];
  maintainerr: Pick<MaintainerrClient, "exclude" | "include">;
  now?: () => Date;
};
