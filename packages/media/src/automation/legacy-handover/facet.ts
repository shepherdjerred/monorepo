import type { MediaAutomationContext } from "#automation/context.ts";
import {
  CommonBootstrapSchema,
  createGates,
  LegacyAppsBootstrapSchema,
} from "#automation/network/bootstrap.ts";
import { RadarrClient, SonarrClient } from "#integrations/legacy-apps/arr.ts";
import { MaintainerrClient } from "#integrations/legacy-apps/maintainerr.ts";
import {
  LegacyHandoverInputSchema,
  type LegacyHandoverActivities,
} from "#shared/legacy-handover/contract.ts";
import { handOverLegacyTitles } from "./run.ts";

export function createLegacyHandoverFacet(
  context: MediaAutomationContext,
  environment: Record<string, string | undefined>,
): LegacyHandoverActivities {
  const gates = createGates(
    CommonBootstrapSchema.parse(environment).ENVIRONMENT,
  );
  return {
    async handOverLegacyTitles(input) {
      const { titles } = LegacyHandoverInputSchema.parse(input);
      // Read here, so only the handover fails when an old app is not set up.
      const config = LegacyAppsBootstrapSchema.parse(environment);
      const sonarr = new SonarrClient({
        baseUrl: config.SONARR_URL,
        apiKey: config.SONARR_API_KEY,
      });
      const radarr = new RadarrClient({
        baseUrl: config.RADARR_URL,
        apiKey: config.RADARR_API_KEY,
      });
      return await handOverLegacyTitles(
        {
          ...context,
          apps: [sonarr, radarr],
          maintainerr: new MaintainerrClient(config.MAINTAINERR_URL),
        },
        {
          releaseAll: await gates.legacyHandover(),
          chosen: new Set(titles),
        },
      );
    },
  };
}
